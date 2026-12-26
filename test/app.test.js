const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET =
  'test-only-session-secret-that-is-long-enough-for-validation';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASS = 'test-password-with-more-than-twelve-characters';

const { adminPass, adminUser } = require('../src/config');
const { createDatabase } = require('../src/db');
const createApp = require('../src/app');
const { escapeCsvCell, isValidDate } = require('../src/routes/transactions');

const extractCsrfToken = (html) => {
  const match = html.match(/name="_csrf" value="([a-f0-9]+)"/);

  assert.ok(match, 'Expected a CSRF token in the rendered form');

  return match[1];
};

const getSessionCookie = (response) => {
  const setCookieHeader = response.headers.get('set-cookie');

  assert.ok(setCookieHeader, 'Expected the server to set a session cookie');

  return setCookieHeader.split(';')[0];
};

const login = async (baseUrl, username, password) => {
  const loginPageResponse = await fetch(`${baseUrl}/login`);
  const loginPageHtml = await loginPageResponse.text();
  const cookie = getSessionCookie(loginPageResponse);
  const response = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      _csrf: extractCsrfToken(loginPageHtml),
      username,
      password,
    }),
    redirect: 'manual',
  });

  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/');

  return getSessionCookie(response);
};

const getCsrfToken = async (baseUrl, cookie, route) => {
  const response = await fetch(`${baseUrl}${route}`, {
    headers: { cookie },
  });

  assert.equal(response.status, 200);

  return extractCsrfToken(await response.text());
};

const postForm = (baseUrl, route, cookie, csrfToken, fields = {}) =>
  fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ _csrf: csrfToken, ...fields }),
    redirect: 'manual',
  });

test('paginates customers, transactions, and inventory documents by ten', async (context) => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'internal-crm-pagination-test-'),
  );
  const db = createDatabase({
    adminPass,
    adminUser,
    databasePath: temporaryDirectory,
  });
  const server = createApp(db).listen(0, '127.0.0.1');

  context.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  await new Promise((resolve) => server.once('listening', resolve));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const cookie = await login(baseUrl, adminUser, adminPass);
  const insertCustomer = db.prepare(
    'INSERT INTO customers (name, status) VALUES (?, ?)',
  );
  const insertTransaction = db.prepare(
    `INSERT INTO transactions
      (type, amount, category, description, transaction_date)
     VALUES ('THU', ?, 'Bán hàng', ?, '2026-11-27')`,
  );
  const insertDocument = db.prepare(
    `INSERT INTO inventory_documents
      (document_type, document_date, party_name, payment_status)
     VALUES ('PURCHASE', '2026-11-27', ?, 'Đã thanh toán')`,
  );

  db.prepare('DELETE FROM transactions').run();
  for (let index = 1; index <= 12; index += 1) {
    const number = String(index).padStart(2, '0');
    insertCustomer.run(`Pagination customer ${number}`, 'Tiềm năng');
    insertTransaction.run(1000 + index, `Pagination transaction ${number}`);
    insertDocument.run(`Pagination document ${number}`);
  }

  const customerFirstPage = await fetch(
    `${baseUrl}/customers?q=${encodeURIComponent('Pagination customer')}`,
    { headers: { cookie } },
  );
  const customerFirstHtml = await customerFirstPage.text();
  assert.match(customerFirstHtml, /1–10/);
  assert.match(customerFirstHtml, /12<\/span> khách hàng/);
  assert.match(customerFirstHtml, /Pagination customer 12/);
  assert.doesNotMatch(customerFirstHtml, /Pagination customer 02/);

  const customerSecondPage = await fetch(
    `${baseUrl}/customers?q=${encodeURIComponent('Pagination customer')}` +
      '&page=2',
    { headers: { cookie } },
  );
  const customerSecondHtml = await customerSecondPage.text();
  assert.match(customerSecondHtml, /11–12/);
  assert.match(customerSecondHtml, /Pagination customer 02/);
  assert.doesNotMatch(customerSecondHtml, /Pagination customer 12/);
  assert.ok(
    customerSecondHtml.includes(
      '/customers?q=Pagination+customer&amp;page=1',
    ),
  );

  const transactionSecondPage = await fetch(
    `${baseUrl}/transactions?type=THU&page=2`,
    { headers: { cookie } },
  );
  const transactionSecondHtml = await transactionSecondPage.text();
  assert.match(transactionSecondHtml, /11–12/);
  assert.match(transactionSecondHtml, /12<\/span> giao dịch/);
  assert.match(transactionSecondHtml, /Pagination transaction 02/);
  assert.doesNotMatch(transactionSecondHtml, /Pagination transaction 12/);
  assert.ok(
    transactionSecondHtml.includes(
      '/transactions?type=THU&amp;page=1',
    ),
  );

  const documentSecondPage = await fetch(
    `${baseUrl}/inventory?tab=documents&page=2`,
    { headers: { cookie } },
  );
  const documentSecondHtml = await documentSecondPage.text();
  assert.match(documentSecondHtml, /11–12/);
  assert.match(documentSecondHtml, /12<\/span> chứng từ/);
  assert.match(documentSecondHtml, /Pagination document 02/);
  assert.doesNotMatch(documentSecondHtml, /Pagination document 12/);
  assert.ok(
    documentSecondHtml.includes(
      '/inventory?tab=documents&amp;page=1',
    ),
  );
  assert.match(
    documentSecondHtml,
    /id="inventory-documents-tab"[^>]*aria-selected="true"/,
  );
});

test('protects CRM routes, validates CSRF, escapes customer input, and exports filtered CSV', async (context) => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'internal-crm-finance-test-'),
  );
  const db = createDatabase({
    adminPass,
    adminUser,
    databasePath: temporaryDirectory,
  });
  const server = createApp(db).listen(0, '127.0.0.1');

  context.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  await new Promise((resolve) => server.once('listening', resolve));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const appScriptResponse = await fetch(`${baseUrl}/app.js`);
  await appScriptResponse.arrayBuffer();

  assert.equal(appScriptResponse.status, 200);
  assert.equal(appScriptResponse.headers.get('cache-control'), 'no-cache');

  const unauthenticatedResponse = await fetch(`${baseUrl}/customers`, {
    redirect: 'manual',
  });

  assert.equal(unauthenticatedResponse.status, 302);
  assert.equal(unauthenticatedResponse.headers.get('location'), '/login');

  const loginPageResponse = await fetch(`${baseUrl}/login`);
  const loginHtml = await loginPageResponse.text();
  const loginCsrfToken = extractCsrfToken(loginHtml);
  const anonymousCookie = getSessionCookie(loginPageResponse);
  const invalidCsrfResponse = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      cookie: anonymousCookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      _csrf: 'invalid-token',
      username: adminUser,
      password: adminPass,
    }),
    redirect: 'manual',
  });

  assert.equal(invalidCsrfResponse.status, 403);

  const loginResponse = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      cookie: anonymousCookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      _csrf: loginCsrfToken,
      username: adminUser,
      password: adminPass,
    }),
    redirect: 'manual',
  });

  assert.equal(loginResponse.status, 302);
  assert.equal(loginResponse.headers.get('location'), '/');

  const authenticatedCookie = getSessionCookie(loginResponse);
  const transactionsPageResponse = await fetch(`${baseUrl}/transactions`, {
    headers: { cookie: authenticatedCookie },
  });
  const transactionsHtml = await transactionsPageResponse.text();
  const csrfToken = extractCsrfToken(transactionsHtml);

  assert.equal(transactionsPageResponse.status, 200);
  assert.match(transactionsHtml, /Sổ thu chi/);
  assert.match(transactionsHtml, /data-dropdown-toggle="profile-dropdown"/);
  assert.match(transactionsHtml, /href="\/account"/);
  assert.match(transactionsHtml, /<form method="post" action="\/logout">/);
  assert.match(transactionsHtml, /sweetalert2@11\/dist\/sweetalert2\.min\.css/);
  assert.match(
    transactionsHtml,
    /<script src="\/app\.js\?v=[a-f0-9]{12}" defer><\/script>/,
  );

  const createCustomerResponse = await fetch(`${baseUrl}/customers`, {
    method: 'POST',
    headers: {
      cookie: authenticatedCookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      _csrf: csrfToken,
      name: '<img src=x onerror=alert(1)>',
      phone: '',
      email: '',
      status: 'Tiềm năng',
      notes: '',
    }),
    redirect: 'manual',
  });

  assert.equal(createCustomerResponse.status, 302);

  const customerPageResponse = await fetch(`${baseUrl}/customers`, {
    headers: { cookie: authenticatedCookie },
  });
  const customerHtml = await customerPageResponse.text();

  assert.equal(customerPageResponse.status, 200);
  assert.match(customerHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(customerHtml, /<img src=x onerror=alert\(1\)>/);
  assert.match(customerHtml, /data-modal-toggle="customer-details-modal"/);

  const csvResponse = await fetch(`${baseUrl}/transactions/export.csv?type=THU`, {
    headers: { cookie: authenticatedCookie },
  });
  const csvBuffer = Buffer.from(await csvResponse.arrayBuffer());
  const csv = csvBuffer.toString('utf8');

  assert.equal(csvResponse.status, 200);
  assert.deepEqual([...csvBuffer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(csv, /"Loại","Số tiền \(VNĐ\)"/);
  assert.match(csv, /"Thu"/);
  assert.doesNotMatch(csv, /"Chi"/);
});

test('enforces staff permissions and the transaction approval workflow', async (context) => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'internal-crm-finance-approval-test-'),
  );
  const db = createDatabase({
    adminPass,
    adminUser,
    databasePath: temporaryDirectory,
  });
  const server = createApp(db).listen(0, '127.0.0.1');

  context.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  await new Promise((resolve) => server.once('listening', resolve));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const adminCookie = await login(baseUrl, adminUser, adminPass);
  const adminCsrfToken = await getCsrfToken(baseUrl, adminCookie, '/users');
  const accountantPassword = 'accountant-password-12';
  const cashierPassword = 'cashier-password-123';

  const createAccountantResponse = await postForm(
    baseUrl,
    '/users',
    adminCookie,
    adminCsrfToken,
    {
      fullName: 'Nhân viên kế toán',
      username: 'accountant01',
      password: accountantPassword,
      role: 'accountant',
    },
  );
  const createCashierResponse = await postForm(
    baseUrl,
    '/users',
    adminCookie,
    adminCsrfToken,
    {
      fullName: 'Nhân viên thủ quỹ',
      username: 'cashier01',
      password: cashierPassword,
      role: 'cashier',
    },
  );

  assert.equal(createAccountantResponse.status, 302);
  assert.equal(createCashierResponse.status, 302);

  const usersPageResponse = await fetch(`${baseUrl}/users`, {
    headers: { cookie: adminCookie },
  });
  const usersHtml = await usersPageResponse.text();
  const cashierId = db
    .prepare("SELECT id FROM users WHERE username = 'cashier01'")
    .get().id;
  const promoteCashierResponse = await postForm(
    baseUrl,
    `/users/${cashierId}/role`,
    adminCookie,
    adminCsrfToken,
    { role: 'accountant' },
  );
  const restoreCashierRoleResponse = await postForm(
    baseUrl,
    `/users/${cashierId}/role`,
    adminCookie,
    adminCsrfToken,
    { role: 'cashier' },
  );

  assert.equal(usersPageResponse.status, 200);
  assert.match(usersHtml, /data-modal-toggle="user-create-modal"/);
  assert.match(usersHtml, /id="user-create-modal"/);
  assert.match(usersHtml, /data-user-open="/);
  assert.match(usersHtml, /id="user-action-modal"/);
  assert.doesNotMatch(usersHtml, /Quyền duyệt phiếu|Lưu quyền|canApprove/);
  assert.doesNotMatch(
    usersHtml,
    /name="fullName" value="Nhân viên kế toán"/,
  );
  assert.equal(promoteCashierResponse.status, 302);
  assert.equal(restoreCashierRoleResponse.status, 302);

  const accountantId = db
    .prepare("SELECT id FROM users WHERE username = 'accountant01'")
    .get().id;
  const updatedAccountantPassword = 'accountant-password-changed';
  const updateAccountantResponse = await postForm(
    baseUrl,
    `/users/${accountantId}`,
    adminCookie,
    adminCsrfToken,
    {
      fullName: 'Kế toán đã cập nhật',
      username: 'accountant01',
      password: updatedAccountantPassword,
      passwordConfirmation: updatedAccountantPassword,
    },
  );

  assert.equal(updateAccountantResponse.status, 302);
  assert.equal(
    db.prepare('SELECT full_name FROM users WHERE id = ?')
      .get(accountantId).full_name,
    'Kế toán đã cập nhật',
  );

  const accountantCookie = await login(
    baseUrl,
    'accountant01',
    updatedAccountantPassword,
  );
  const accountantCsrfToken = await getCsrfToken(
    baseUrl,
    accountantCookie,
    '/transactions',
  );
  const transactionFields = {
    type: 'CHI',
    amount: '1234',
    category: 'Văn phòng',
    description: 'Phiếu chờ duyệt',
    transactionDate: new Date().toISOString().slice(0, 10),
    paymentStatus: 'Công nợ',
    customerId: '',
  };
  const createPendingResponse = await postForm(
    baseUrl,
    '/transactions',
    accountantCookie,
    accountantCsrfToken,
    transactionFields,
  );
  const pendingTransaction = db
    .prepare(
      `SELECT id, approval_status, created_by, payment_status
       FROM transactions
       WHERE description = ?`,
    )
    .get(transactionFields.description);
  const createCustomerAsAccountantResponse = await postForm(
    baseUrl,
    '/customers',
    accountantCookie,
    accountantCsrfToken,
    {
       name: 'Khách hàng do kế toán tạo',
       phone: '',
       email: '',
       status: 'Tiềm năng',
       notes: '',
    },
  );
  const editPendingAsAccountantResponse = await postForm(
    baseUrl,
    `/transactions/${pendingTransaction.id}`,
    accountantCookie,
    accountantCsrfToken,
    { ...transactionFields, amount: '2234' },
  );

  assert.equal(createPendingResponse.status, 302);
  assert.equal(createCustomerAsAccountantResponse.status, 302);
  assert.equal(editPendingAsAccountantResponse.status, 302);
  assert.equal(
    db.prepare('SELECT amount FROM transactions WHERE id = ?')
       .get(pendingTransaction.id).amount,
    2234,
  );
  assert.equal(pendingTransaction.approval_status, 'PENDING');
  assert.equal(
    pendingTransaction.created_by,
    accountantId,
  );

  const receiptFields = {
    ...transactionFields,
    type: 'THU',
    category: 'Dịch vụ',
    description: 'Phiếu thu kế toán tự duyệt',
  };
  const receiptResponse = await postForm(
    baseUrl,
    '/transactions',
    accountantCookie,
    accountantCsrfToken,
    receiptFields,
  );
  const receipt = db
    .prepare(
      `SELECT approval_status, reviewed_by
       FROM transactions WHERE description = ?`,
    )
    .get(receiptFields.description);

  assert.equal(receiptResponse.status, 302);
  assert.deepEqual(receipt, {
    approval_status: 'APPROVED',
    reviewed_by: accountantId,
  });
  const receiptTransactionsPage = await fetch(
    `${baseUrl}/transactions?type=THU`,
    { headers: { cookie: accountantCookie } },
  );
  const receiptTransactionsHtml = await receiptTransactionsPage.text();
  assert.match(receiptTransactionsHtml, /id="transactions-income-tab"[^>]*aria-selected="true"/);
  assert.match(receiptTransactionsHtml, /Phiếu thu kế toán tự duyệt/);
  assert.doesNotMatch(receiptTransactionsHtml, /Phiếu chờ duyệt/);

  const pendingTransactionsPage = await fetch(`${baseUrl}/transactions?type=CHI`, {
    headers: { cookie: accountantCookie },
  });
  const pendingTransactionsHtml = await pendingTransactionsPage.text();
  assert.match(pendingTransactionsHtml, /id="transactions-expense-tab"[^>]*aria-selected="true"/);
  assert.match(pendingTransactionsHtml, /Phiếu chờ duyệt/);
  assert.doesNotMatch(pendingTransactionsHtml, /Phiếu thu kế toán tự duyệt/);
  assert.match(
    pendingTransactionsHtml,
    new RegExp(`aria-label="Xóa phiếu #${pendingTransaction.id}"`),
  );

  const adminApprovalResponse = await postForm(
    baseUrl,
    `/transactions/${pendingTransaction.id}/approve`,
    adminCookie,
    adminCsrfToken,
  );
  const accountantApprovalResponse = await postForm(
    baseUrl,
    `/transactions/${pendingTransaction.id}/approve`,
    accountantCookie,
    accountantCsrfToken,
  );
  assert.equal(adminApprovalResponse.status, 403);
  assert.equal(accountantApprovalResponse.status, 403);

  const cashierCookie = await login(baseUrl, 'cashier01', cashierPassword);
  const cashierCsrfToken = await getCsrfToken(
    baseUrl,
    cashierCookie,
    '/transactions',
  );
  const cashierTransactionsResponse = await fetch(
    `${baseUrl}/transactions?type=CHI`,
    { headers: { cookie: cashierCookie } },
  );
  const cashierTransactionsHtml = await cashierTransactionsResponse.text();

  assert.equal(cashierTransactionsResponse.status, 200);
  assert.match(
    cashierTransactionsHtml,
    new RegExp(`aria-label="Xem phiếu #${pendingTransaction.id}"`),
  );
  assert.match(
    cashierTransactionsHtml,
    /data-modal-toggle="transaction-details-modal"/,
  );
  assert.doesNotMatch(cashierTransactionsHtml, /title="Duyệt phiếu"/);
  assert.doesNotMatch(
    cashierTransactionsHtml,
    new RegExp(`aria-label="Sửa phiếu #${pendingTransaction.id}"`),
  );

  const createCustomerResponse = await postForm(
    baseUrl,
    '/customers',
    cashierCookie,
    cashierCsrfToken,
    {
      name: 'Không được phép tạo',
      phone: '',
      email: '',
      status: 'Tiềm năng',
      notes: '',
    },
  );
  const editPendingResponse = await postForm(
    baseUrl,
    `/transactions/${pendingTransaction.id}`,
    cashierCookie,
    cashierCsrfToken,
    { ...transactionFields, amount: '9999' },
  );
  const markPendingAsPaidResponse = await postForm(
    baseUrl,
    `/transactions/${pendingTransaction.id}/paid`,
    cashierCookie,
    cashierCsrfToken,
  );

  assert.equal(createCustomerResponse.status, 403);
  assert.equal(editPendingResponse.status, 403);
  assert.equal(markPendingAsPaidResponse.status, 403);
  const cashierUsersResponse = await fetch(`${baseUrl}/users`, {
    headers: { cookie: cashierCookie },
  });
  assert.equal(cashierUsersResponse.status, 403);
  assert.equal(
    db.prepare('SELECT payment_status FROM transactions WHERE id = ?')
      .get(pendingTransaction.id).payment_status,
    'Công nợ',
  );

  const selfApproveFields = {
    ...transactionFields,
    amount: '5678',
    description: 'Phiếu tự duyệt',
    paymentStatus: 'Đã thanh toán',
  };
  const createSelfApproveResponse = await postForm(
    baseUrl,
    '/transactions',
    cashierCookie,
    cashierCsrfToken,
    selfApproveFields,
  );
  const selfApproveTransaction = db
    .prepare('SELECT id FROM transactions WHERE description = ?')
    .get(selfApproveFields.description);
  const cashierListingWithOwnTransaction = await fetch(
    `${baseUrl}/transactions?type=CHI`,
    { headers: { cookie: cashierCookie } },
  );
  const cashierListingWithOwnTransactionHtml =
    await cashierListingWithOwnTransaction.text();
  const editOwnPendingResponse = await postForm(
    baseUrl,
    `/transactions/${selfApproveTransaction.id}`,
    cashierCookie,
    cashierCsrfToken,
    { ...selfApproveFields, amount: '6789' },
  );
  const selfApproveResponse = await postForm(
    baseUrl,
    `/transactions/${selfApproveTransaction.id}/approve`,
    cashierCookie,
    cashierCsrfToken,
  );

  assert.equal(createSelfApproveResponse.status, 302);
  assert.match(
    cashierListingWithOwnTransactionHtml,
    new RegExp(`aria-label="Xem phiếu #${selfApproveTransaction.id}"`),
  );
  assert.match(
    cashierListingWithOwnTransactionHtml,
    new RegExp(`aria-label="Sửa phiếu #${selfApproveTransaction.id}"`),
  );
  assert.equal(editOwnPendingResponse.status, 302);
  assert.equal(selfApproveResponse.status, 403);
  assert.deepEqual(
    db
      .prepare(
        'SELECT approval_status, reviewed_by FROM transactions WHERE id = ?',
      )
      .get(selfApproveTransaction.id),
    {
      approval_status: 'PENDING',
      reviewed_by: null,
    },
  );

  const editOwnPendingResponseAgain = await postForm(
    baseUrl,
    `/transactions/${selfApproveTransaction.id}`,
    cashierCookie,
    cashierCsrfToken,
    { ...selfApproveFields, amount: '7890' },
  );
  const approveOwnEditedResponse = await postForm(
    baseUrl,
    `/transactions/${selfApproveTransaction.id}/approve`,
    cashierCookie,
    cashierCsrfToken,
  );

  assert.equal(editOwnPendingResponseAgain.status, 302);
  assert.equal(approveOwnEditedResponse.status, 403);
  assert.equal(
    db.prepare('SELECT amount FROM transactions WHERE id = ?')
      .get(selfApproveTransaction.id).amount,
    7890,
  );
  assert.equal(
    db.prepare('SELECT approval_status FROM transactions WHERE id = ?')
      .get(selfApproveTransaction.id).approval_status,
    'PENDING',
  );

  const deleteOwnPendingResponse = await postForm(
    baseUrl,
    `/transactions/${selfApproveTransaction.id}/delete`,
    cashierCookie,
    cashierCsrfToken,
  );
  const deleteOtherPendingResponse = await postForm(
    baseUrl,
    `/transactions/${pendingTransaction.id}/delete`,
    cashierCookie,
    cashierCsrfToken,
  );
  const accountantDeleteFields = {
    ...selfApproveFields,
    description: 'Phiếu chờ duyệt kế toán xóa',
  };
  await postForm(
    baseUrl,
    '/transactions',
    cashierCookie,
    cashierCsrfToken,
    accountantDeleteFields,
  );
  const accountantDeleteTransaction = db
    .prepare('SELECT id FROM transactions WHERE description = ?')
    .get(accountantDeleteFields.description);
  const accountantDeletePendingResponse = await postForm(
    baseUrl,
    `/transactions/${accountantDeleteTransaction.id}/delete`,
    accountantCookie,
    accountantCsrfToken,
  );

  assert.equal(deleteOwnPendingResponse.status, 302);
  assert.equal(deleteOtherPendingResponse.status, 403);
  assert.equal(accountantDeletePendingResponse.status, 302);
  assert.equal(
    db.prepare('SELECT 1 FROM transactions WHERE id = ?')
      .get(accountantDeleteTransaction.id),
    undefined,
  );

  const rejectedFields = {
    ...transactionFields,
    amount: '5000',
    description: 'Phiếu bị từ chối',
  };
  await postForm(
    baseUrl,
    '/transactions',
    cashierCookie,
    cashierCsrfToken,
    rejectedFields,
  );
  const rejectedTransaction = db
    .prepare('SELECT id FROM transactions WHERE description = ?')
    .get(rejectedFields.description);
  const missingReasonResponse = await postForm(
    baseUrl,
    `/transactions/${rejectedTransaction.id}/reject`,
    cashierCookie,
    cashierCsrfToken,
  );
  const rejectResponse = await postForm(
    baseUrl,
    `/transactions/${rejectedTransaction.id}/reject`,
    cashierCookie,
    cashierCsrfToken,
    { reason: 'Thiếu chứng từ' },
  );

  assert.equal(missingReasonResponse.status, 403);
  assert.equal(rejectResponse.status, 403);
  assert.deepEqual(
    db
      .prepare(
        `SELECT approval_status, rejection_reason
         FROM transactions WHERE id = ?`,
      )
      .get(rejectedTransaction.id),
    {
      approval_status: 'PENDING',
      rejection_reason: '',
    },
  );

  const [year, month] = transactionFields.transactionDate.split('-');
  const dashboardResponse = await fetch(
    `${baseUrl}/?month=${Number(month)}&year=${year}`,
    { headers: { cookie: accountantCookie } },
  );
  const dashboardHtml = await dashboardResponse.text();
  const incomeMetric = dashboardHtml.match(
    /Tổng thu đã thanh toán<\/p>\s*<p[^>]*>([^<]+)<\/p>/,
  );

  assert.equal(dashboardResponse.status, 200);
  assert.ok(incomeMetric);
  assert.equal(incomeMetric[1], '15.000.000 ₫');

  const accountPageResponse = await fetch(`${baseUrl}/account`, {
    headers: { cookie: accountantCookie },
  });
  const accountHtml = await accountPageResponse.text();
  const accountCsrfToken = extractCsrfToken(accountHtml);
  const selfUpdatedPassword = 'accountant-self-password-123';
  const accountUpdateFields = {
    fullName: 'Kế toán tự cập nhật',
    username: 'accountant.self',
    password: selfUpdatedPassword,
    passwordConfirmation: selfUpdatedPassword,
  };
  const incorrectCurrentPasswordResponse = await postForm(
    baseUrl,
    '/account',
    accountantCookie,
    accountCsrfToken,
    {
      ...accountUpdateFields,
      currentPassword: 'not-the-current-password',
    },
  );
  const accountUpdateResponse = await postForm(
    baseUrl,
    '/account',
    accountantCookie,
    accountCsrfToken,
    {
      ...accountUpdateFields,
      currentPassword: updatedAccountantPassword,
    },
  );

  assert.equal(accountPageResponse.status, 200);
  assert.match(accountHtml, /Tài khoản của tôi/);
  assert.equal(incorrectCurrentPasswordResponse.status, 403);
  assert.equal(accountUpdateResponse.status, 302);
  assert.deepEqual(
    db.prepare('SELECT full_name, username FROM users WHERE id = ?')
      .get(accountantId),
    {
      full_name: 'Kế toán tự cập nhật',
      username: 'accountant.self',
    },
  );
  await login(baseUrl, 'accountant.self', selfUpdatedPassword);
});

test('grants managers administrator-level permissions', async (context) => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'internal-crm-finance-manager-test-'),
  );
  const db = createDatabase({
    adminPass,
    adminUser,
    databasePath: temporaryDirectory,
  });
  const server = createApp(db).listen(0, '127.0.0.1');

  context.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  await new Promise((resolve) => server.once('listening', resolve));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const adminCookie = await login(baseUrl, adminUser, adminPass);
  const adminCsrfToken = await getCsrfToken(baseUrl, adminCookie, '/users');
  const managerPassword = 'manager-password-123';
  const createManagerResponse = await postForm(
    baseUrl,
    '/users',
    adminCookie,
    adminCsrfToken,
    {
      fullName: 'Quản lý',
      username: 'manager01',
      password: managerPassword,
      role: 'manager',
    },
  );

  assert.equal(createManagerResponse.status, 302);
  assert.equal(
    db.prepare('SELECT role FROM users WHERE username = ?')
      .get('manager01').role,
    'manager',
  );

  const managerCookie = await login(
    baseUrl,
    'manager01',
    managerPassword,
  );
  const usersPageResponse = await fetch(`${baseUrl}/users`, {
    headers: { cookie: managerCookie },
  });
  const usersHtml = await usersPageResponse.text();
  const managerCsrfToken = extractCsrfToken(usersHtml);

  assert.equal(usersPageResponse.status, 200);
  assert.match(usersHtml, /Quản lý/);

  const createCashierResponse = await postForm(
    baseUrl,
    '/users',
    managerCookie,
    managerCsrfToken,
    {
      fullName: 'Thủ quỹ mới',
      username: 'cashier02',
      password: 'cashier-password-123',
      role: 'cashier',
    },
  );
  const cashierId = db
    .prepare("SELECT id FROM users WHERE username = 'cashier02'")
    .get().id;
  const promoteCashierResponse = await postForm(
    baseUrl,
    `/users/${cashierId}/role`,
    managerCookie,
    managerCsrfToken,
    { role: 'manager' },
  );
  const createCustomerResponse = await postForm(
    baseUrl,
    '/customers',
    managerCookie,
    managerCsrfToken,
    {
      name: 'Khách hàng do quản lý tạo',
      phone: '',
      email: '',
      status: 'Tiềm năng',
      notes: '',
    },
  );
  const transactionFields = {
    type: 'THU',
    amount: '1234',
    category: 'Dịch vụ',
    description: 'Phiếu do quản lý tạo',
    transactionDate: new Date().toISOString().slice(0, 10),
    paymentStatus: 'Công nợ',
    customerId: '',
  };
  const createTransactionResponse = await postForm(
    baseUrl,
    '/transactions',
    managerCookie,
    managerCsrfToken,
    transactionFields,
  );
  const transaction = db
    .prepare('SELECT id, approval_status FROM transactions WHERE description = ?')
    .get(transactionFields.description);

  assert.equal(createCashierResponse.status, 302);
  assert.equal(promoteCashierResponse.status, 302);
  assert.equal(
    db.prepare('SELECT role FROM users WHERE id = ?').get(cashierId).role,
    'manager',
  );
  assert.equal(createCustomerResponse.status, 302);
  assert.equal(createTransactionResponse.status, 302);
  assert.ok(transaction);
  assert.equal(transaction.approval_status, 'PENDING');

  const adminApprovalResponse = await postForm(
    baseUrl,
    `/transactions/${transaction.id}/approve`,
    adminCookie,
    adminCsrfToken,
  );
  const adminTransactionsPage = await fetch(`${baseUrl}/transactions`, {
    headers: { cookie: adminCookie },
  });
  const adminTransactionsHtml = await adminTransactionsPage.text();
  const managerTransactionsPage = await fetch(`${baseUrl}/transactions`, {
    headers: { cookie: managerCookie },
  });
  const managerTransactionsHtml = await managerTransactionsPage.text();
  const approveResponse = await postForm(
    baseUrl,
    `/transactions/${transaction.id}/approve`,
    managerCookie,
    managerCsrfToken,
  );
  const editApprovedResponse = await postForm(
    baseUrl,
    `/transactions/${transaction.id}`,
    managerCookie,
    managerCsrfToken,
    { ...transactionFields, amount: '9999' },
  );
  const deleteResponse = await postForm(
    baseUrl,
    `/transactions/${transaction.id}/delete`,
    managerCookie,
    managerCsrfToken,
  );

  assert.equal(adminApprovalResponse.status, 403);
  assert.doesNotMatch(adminTransactionsHtml, /title="Duyệt phiếu"/);
  assert.match(managerTransactionsHtml, /title="Duyệt phiếu"/);
  assert.equal(approveResponse.status, 302);
  assert.equal(editApprovedResponse.status, 403);
  assert.equal(deleteResponse.status, 302);
  assert.equal(
    db.prepare('SELECT 1 FROM transactions WHERE id = ?').get(transaction.id),
    undefined,
  );

  const managerDeleteFields = {
    ...transactionFields,
    description: 'Phiếu chờ duyệt do quản lý xóa',
  };
  await postForm(
    baseUrl,
    '/transactions',
    managerCookie,
    managerCsrfToken,
    managerDeleteFields,
  );
  const managerDeleteTransaction = db
    .prepare('SELECT id FROM transactions WHERE description = ?')
    .get(managerDeleteFields.description);
  const managerDeleteResponse = await postForm(
    baseUrl,
    `/transactions/${managerDeleteTransaction.id}/delete`,
    managerCookie,
    managerCsrfToken,
  );

  assert.equal(managerDeleteResponse.status, 302);
  assert.equal(
    db.prepare('SELECT 1 FROM transactions WHERE id = ?')
      .get(managerDeleteTransaction.id),
    undefined,
  );

  const linkedTransactionId = Number(
    db
      .prepare(
        `INSERT INTO transactions
          (type, amount, category, description, transaction_date,
           payment_status, approval_status, created_by)
         VALUES ('THU', 1234, 'Bán hàng', 'Phiếu kho chờ duyệt', ?, 'Công nợ',
           'PENDING', ?)`,
      )
      .run(transactionFields.transactionDate, cashierId).lastInsertRowid,
  );
  const linkedDocumentId = Number(
    db
      .prepare(
        `INSERT INTO inventory_documents
          (document_type, document_date, party_name, payment_status,
           transaction_id, created_by)
         VALUES ('SALE', ?, 'Khách hàng', 'Công nợ', ?, ?)`,
      )
      .run(transactionFields.transactionDate, linkedTransactionId, cashierId)
      .lastInsertRowid,
  );
  const deleteLinkedPendingResponse = await postForm(
    baseUrl,
    `/transactions/${linkedTransactionId}/delete`,
    managerCookie,
    managerCsrfToken,
  );

  assert.equal(deleteLinkedPendingResponse.status, 302);
  assert.equal(
    db.prepare('SELECT 1 FROM transactions WHERE id = ?')
      .get(linkedTransactionId),
    undefined,
  );
  assert.equal(
    db.prepare('SELECT 1 FROM inventory_documents WHERE id = ?')
      .get(linkedDocumentId),
    undefined,
  );

  const rejectedFields = {
    ...transactionFields,
    description: 'Phiếu do quản lý từ chối',
  };
  await postForm(
    baseUrl,
    '/transactions',
    managerCookie,
    managerCsrfToken,
    rejectedFields,
  );
  const rejectedTransaction = db
    .prepare('SELECT id FROM transactions WHERE description = ?')
    .get(rejectedFields.description);
  const missingReasonResponse = await postForm(
    baseUrl,
    `/transactions/${rejectedTransaction.id}/reject`,
    managerCookie,
    managerCsrfToken,
  );
  const rejectResponse = await postForm(
    baseUrl,
    `/transactions/${rejectedTransaction.id}/reject`,
    managerCookie,
    managerCsrfToken,
    { reason: 'Thiếu chứng từ' },
  );
  const rejectedCsvResponse = await fetch(
    `${baseUrl}/transactions/export.csv?approvalStatus=REJECTED`,
    { headers: { cookie: managerCookie } },
  );
  const rejectedCsv = await rejectedCsvResponse.text();

  assert.equal(missingReasonResponse.status, 400);
  assert.equal(rejectResponse.status, 302);
  assert.deepEqual(
    db
      .prepare(
        `SELECT approval_status, rejection_reason
         FROM transactions WHERE id = ?`,
      )
      .get(rejectedTransaction.id),
    {
      approval_status: 'REJECTED',
      rejection_reason: 'Thiếu chứng từ',
    },
  );
  assert.equal(rejectedCsvResponse.status, 200);
  assert.match(rejectedCsv, /"Từ chối"/);
  assert.match(rejectedCsv, /"Phiếu do quản lý từ chối"/);
  const deleteRejectedResponse = await postForm(
    baseUrl,
    `/transactions/${rejectedTransaction.id}/delete`,
    managerCookie,
    managerCsrfToken,
  );

  assert.equal(deleteRejectedResponse.status, 302);
  assert.equal(
    db.prepare('SELECT 1 FROM transactions WHERE id = ?')
      .get(rejectedTransaction.id),
    undefined,
  );
});

test('links inventory documents to cashbook and limits cost visibility', async (context) => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'internal-crm-finance-inventory-test-'),
  );
  const db = createDatabase({
    adminPass,
    adminUser,
    databasePath: temporaryDirectory,
  });
  const server = createApp(db).listen(0, '127.0.0.1');

  context.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  await new Promise((resolve) => server.once('listening', resolve));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const adminCookie = await login(baseUrl, adminUser, adminPass);
  const adminCsrfToken = await getCsrfToken(baseUrl, adminCookie, '/users');
  const managerPassword = 'inventory-manager-password';
  const accountantPassword = 'inventory-accountant-password';
  const cashierPassword = 'inventory-cashier-password';

  await postForm(baseUrl, '/users', adminCookie, adminCsrfToken, {
    fullName: 'Quản lý kho',
    username: 'inventory.manager',
    password: managerPassword,
    role: 'manager',
  });
  await postForm(baseUrl, '/users', adminCookie, adminCsrfToken, {
    fullName: 'Kế toán kho',
    username: 'inventory.accountant',
    password: accountantPassword,
    role: 'accountant',
  });
  await postForm(baseUrl, '/users', adminCookie, adminCsrfToken, {
    fullName: 'Thủ quỹ kho',
    username: 'inventory.cashier',
    password: cashierPassword,
    role: 'cashier',
  });

  const managerCookie = await login(
    baseUrl,
    'inventory.manager',
    managerPassword,
  );
  const accountantCookie = await login(
    baseUrl,
    'inventory.accountant',
    accountantPassword,
  );
  const accountantId = db
    .prepare("SELECT id FROM users WHERE username = 'inventory.accountant'")
    .get().id;
  const accountantCsrfToken = await getCsrfToken(
    baseUrl,
    accountantCookie,
    '/inventory',
  );
  const managerCsrfToken = await getCsrfToken(
    baseUrl,
    managerCookie,
    '/inventory',
  );
  const initialInventoryResponse = await fetch(`${baseUrl}/inventory`, {
    headers: { cookie: managerCookie },
  });
  const initialInventoryHtml = await initialInventoryResponse.text();

  assert.doesNotMatch(initialInventoryHtml, /inventory-sku|name="sku"/);
  assert.match(
    initialInventoryHtml,
    /class="sm:col-span-2"><label for="inventory-name"/,
  );
  assert.match(initialInventoryHtml, /<select id="inventory-category"/);
  assert.match(initialInventoryHtml, /<select id="inventory-unit"/);
  assert.match(initialInventoryHtml, /role="tablist"/);
  assert.match(initialInventoryHtml, /action="\/inventory\/warehouses"/);
  assert.match(
    initialInventoryHtml,
    /id="inventory-products-tab"[^>]*aria-selected="true"/,
  );
  assert.match(
    initialInventoryHtml,
    /id="inventory-documents-panel"[^>]*class="panel-card hidden"/,
  );
  assert.doesNotMatch(initialInventoryHtml, /id="inventory-options-auto-open"/);

  for (const [type, name] of [
    ['categories', 'Phụ kiện'],
    ['units', 'Bộ'],
  ]) {
    const response = await postForm(
      baseUrl,
      `/inventory/options/${type}`,
      managerCookie,
      managerCsrfToken,
      { name },
    );

    assert.equal(response.status, 302);
    assert.equal(
      response.headers.get('location'),
      '/inventory?manageOptions=1',
    );
  }
  const optionsModalResponse = await fetch(
    `${baseUrl}/inventory?manageOptions=1`,
    { headers: { cookie: managerCookie } },
  );
  assert.match(
    await optionsModalResponse.text(),
    /id="inventory-options-auto-open"/,
  );

  for (const [type, name] of [
    ['categories', 'Danh mục tạm'],
    ['units', 'Đơn vị tạm'],
  ]) {
    const createResponse = await postForm(
      baseUrl,
      `/inventory/options/${type}`,
      managerCookie,
      managerCsrfToken,
      { name },
    );
    assert.equal(createResponse.status, 302);
    assert.equal(
      createResponse.headers.get('location'),
      '/inventory?manageOptions=1',
    );

    const table =
      type === 'categories' ? 'inventory_categories' : 'inventory_units';
    const optionId = db
      .prepare(`SELECT id FROM ${table} WHERE name = ?`)
      .get(name).id;
    const deleteResponse = await postForm(
      baseUrl,
      `/inventory/options/${type}/${optionId}/delete`,
      managerCookie,
      managerCsrfToken,
    );
    assert.equal(deleteResponse.status, 302);
    assert.equal(
      deleteResponse.headers.get('location'),
      '/inventory?manageOptions=1',
    );
  }

  const accountantProductResponse = await postForm(
    baseUrl,
    '/inventory/products',
    accountantCookie,
    accountantCsrfToken,
    {
      name: 'Sản phẩm kế toán',
      category: 'Đồ uống',
      unit: 'Bộ',
      costPrice: '50',
      salePrice: '100',
    },
  );

  assert.equal(accountantProductResponse.status, 302);
  const accountantProduct = db
    .prepare("SELECT id, sku FROM products WHERE name = 'Sản phẩm kế toán'")
    .get();
  assert.match(accountantProduct.sku, /^TRIADU\d{4}$/);
  const warehouseCreateResponse = await postForm(
    baseUrl,
    '/inventory/warehouses',
    managerCookie,
    managerCsrfToken,
    { name: 'Kho Đà Nẵng' },
  );
  assert.equal(warehouseCreateResponse.status, 302);
  const createdWarehouse = db
    .prepare('SELECT id FROM warehouses WHERE name = ?')
    .get('Kho Đà Nẵng');
  assert.equal(
    db
      .prepare(
        'SELECT COUNT(*) AS count FROM product_warehouse_stock WHERE warehouse_id = ?',
      )
      .get(createdWarehouse.id).count,
    db.prepare('SELECT COUNT(*) AS count FROM products').get().count,
  );
  const duplicateWarehouseResponse = await postForm(
    baseUrl,
    '/inventory/warehouses',
    managerCookie,
    managerCsrfToken,
    { name: 'Kho Đà Nẵng' },
  );
  assert.equal(duplicateWarehouseResponse.status, 409);
  const warehouseRenameResponse = await postForm(
    baseUrl,
    `/inventory/warehouses/${createdWarehouse.id}`,
    managerCookie,
    managerCsrfToken,
    { name: 'Kho Đà Nẵng mới' },
  );
  assert.equal(warehouseRenameResponse.status, 302);
  assert.equal(
    db
      .prepare('SELECT name FROM warehouses WHERE id = ?')
      .get(createdWarehouse.id).name,
    'Kho Đà Nẵng mới',
  );
  const warehouseDeleteResponse = await postForm(
    baseUrl,
    `/inventory/warehouses/${createdWarehouse.id}/delete`,
    managerCookie,
    managerCsrfToken,
  );
  assert.equal(warehouseDeleteResponse.status, 302);
  assert.equal(
    db.prepare('SELECT 1 FROM warehouses WHERE id = ?')
      .get(createdWarehouse.id),
    undefined,
  );
  assert.equal(
    db
      .prepare(
        'SELECT 1 FROM product_warehouse_stock WHERE warehouse_id = ? LIMIT 1',
      )
      .get(createdWarehouse.id),
    undefined,
  );
  const updateProductResponse = await postForm(
    baseUrl,
    `/inventory/products/${accountantProduct.id}`,
    managerCookie,
    managerCsrfToken,
    {
      sku: 'MANUAL-SKU-SHOULD-BE-IGNORED',
      name: 'Sản phẩm kế toán',
      category: 'Đồ uống',
      unit: 'Bộ',
      costPrice: '50',
      salePrice: '100',
    },
  );
  assert.equal(updateProductResponse.status, 302);
  assert.equal(
    db
      .prepare('SELECT sku FROM products WHERE id = ?')
      .get(accountantProduct.id).sku,
    accountantProduct.sku,
  );
  const today = new Date().toISOString().slice(0, 10);
  const createProductResponse = await postForm(
    baseUrl,
    '/inventory/products',
    managerCookie,
    managerCsrfToken,
    {
      sku: 'MANUAL-SKU-SHOULD-BE-IGNORED',
      name: 'Sản phẩm kiểm tra tồn',
      category: 'Phụ kiện',
      unit: 'Bộ',
      costPrice: '1000',
      salePrice: '2000',
      promotionType: 'percent',
      promotionValue: '10',
      promotionStartDate: today,
      promotionEndDate: today,
    },
  );

  assert.equal(createProductResponse.status, 302);
  const createdProduct = db
    .prepare("SELECT id, sku FROM products WHERE name = 'Sản phẩm kiểm tra tồn'")
    .get();
  const productId = createdProduct.id;
  const missingWarehouseResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    managerCookie,
    managerCsrfToken,
    {
      type: 'PURCHASE',
      date: today,
      partyName: 'Phiếu thiếu kho',
      paymentStatus: 'Đã thanh toán',
      productId: String(productId),
      quantity: '1',
      unitPrice: '1000',
    },
  );
  assert.equal(missingWarehouseResponse.status, 400);
  assert.match(createdProduct.sku, /^TRIAPK\d{4}$/);
  assert.notEqual(createdProduct.sku, 'MANUAL-SKU-SHOULD-BE-IGNORED');
  const cashbookResponse = await fetch(`${baseUrl}/transactions`, {
    headers: { cookie: managerCookie },
  });
  const cashbookHtml = await cashbookResponse.text();
  assert.equal(cashbookResponse.status, 200);
  assert.match(cashbookHtml, /id="transaction-sales-container"/);
  assert.match(cashbookHtml, /data-can-create-sales="true"/);
  assert.match(cashbookHtml, /transaction-sales-line-template/);
  assert.match(cashbookHtml, /Sản phẩm kiểm tra tồn/);
  const productsDataMatch = cashbookHtml.match(
    /id="transaction-sales-container"[^>]*data-products="([^"]*)"/,
  );
  assert.ok(productsDataMatch);
  const productsForForms = JSON.parse(
    productsDataMatch[1]
      .replace(/&#34;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>'),
  );
  const discountedProduct = productsForForms.find(
    (product) => product.id === productId,
  );
  assert.equal(discountedProduct.effectiveSalePrice, 1800);
  assert.equal(discountedProduct.effectiveSalePriceDate, today);
  const unlinkedSaleResponse = await postForm(
    baseUrl,
    '/transactions',
    managerCookie,
    managerCsrfToken,
    {
      type: 'THU',
      amount: '1000',
      category: 'Bán hàng',
      description: 'Bán hàng không có mặt hàng',
      transactionDate: today,
      paymentStatus: 'Đã thanh toán',
      customerId: '',
    },
  );
  assert.equal(unlinkedSaleResponse.status, 400);
  assert.equal(
    db
      .prepare('SELECT 1 FROM transactions WHERE description = ?')
      .get('Bán hàng không có mặt hàng'),
    undefined,
  );
  const secondProductResponse = await postForm(
    baseUrl,
    '/inventory/products',
    managerCookie,
    managerCsrfToken,
    {
      name: 'Sản phẩm kiểm tra mã tự sinh',
      category: 'Phụ kiện',
      unit: 'Bộ',
      costPrice: '100',
      salePrice: '200',
    },
  );
  assert.equal(secondProductResponse.status, 302);
  const secondGeneratedSku = db
    .prepare("SELECT sku FROM products WHERE name = 'Sản phẩm kiểm tra mã tự sinh'")
    .get().sku;
  assert.match(secondGeneratedSku, /^TRIAPK\d{4}$/);
  assert.notEqual(secondGeneratedSku, createdProduct.sku);
  for (const [type, name] of [
    ['categories', 'Phụ kiện'],
    ['units', 'Bộ'],
  ]) {
    const table =
      type === 'categories' ? 'inventory_categories' : 'inventory_units';
    const optionId = db
      .prepare(`SELECT id FROM ${table} WHERE name = ?`)
      .get(name).id;
    const deleteResponse = await postForm(
      baseUrl,
      `/inventory/options/${type}/${optionId}/delete`,
      managerCookie,
      managerCsrfToken,
    );
    assert.equal(deleteResponse.status, 409);
  }

  const rejectedPurchaseResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    managerCookie,
    managerCsrfToken,
    {
      type: 'PURCHASE',
      date: today,
      warehouseId: '1',
      partyName: 'Nhà cung cấp từ chối',
      paymentStatus: 'Đã thanh toán',
      productId: String(productId),
      quantity: '10',
      unitPrice: '1000',
    },
  );
  const rejectedPurchase = db
    .prepare(
      `SELECT d.id, t.id AS transaction_id
       FROM inventory_documents d
       JOIN transactions t ON t.id = d.transaction_id
       WHERE d.document_type = 'PURCHASE'
         AND d.party_name = 'Nhà cung cấp từ chối'`,
    )
    .get();

  assert.equal(rejectedPurchaseResponse.status, 302);
  const rejectPurchaseResponse = await postForm(
    baseUrl,
    `/transactions/${rejectedPurchase.transaction_id}/reject`,
    managerCookie,
    managerCsrfToken,
    { reason: 'Chứng từ nhập sai' },
  );
  assert.equal(rejectPurchaseResponse.status, 302);
  assert.equal(
    db.prepare('SELECT stock_quantity FROM products WHERE id = ?')
      .get(productId).stock_quantity,
    0,
  );

  const purchaseResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    managerCookie,
    managerCsrfToken,
    {
      type: 'PURCHASE',
      date: today,
      warehouseId: '1',
      partyName: 'Nhà cung cấp kiểm thử',
      paymentStatus: 'Đã thanh toán',
      productId: String(productId),
      quantity: '10',
      unitPrice: '1000',
    },
  );
  const purchaseDocument = db
    .prepare(
      `SELECT d.id, d.approval_status, t.id AS transaction_id,
        t.type, t.amount, t.category, t.customer_id,
        t.approval_status AS transaction_status
       FROM inventory_documents d
       JOIN transactions t ON t.id = d.transaction_id
       WHERE d.document_type = 'PURCHASE'
         AND d.party_name = 'Nhà cung cấp kiểm thử'`,
    )
    .get();

  assert.equal(purchaseResponse.status, 302);
  assert.equal(purchaseDocument.approval_status, 'PENDING');
  assert.equal(purchaseDocument.type, 'CHI');
  assert.equal(purchaseDocument.amount, 10000);
  assert.equal(purchaseDocument.category, 'Nhập hàng');
  assert.equal(purchaseDocument.customer_id, null);
  assert.equal(purchaseDocument.transaction_status, 'PENDING');
  assert.equal(
    db.prepare('SELECT stock_quantity FROM products WHERE id = ?')
      .get(productId).stock_quantity,
    0,
  );

  const purchaseEditResponse = await postForm(
    baseUrl,
    `/inventory/documents/${purchaseDocument.id}`,
    accountantCookie,
    accountantCsrfToken,
    {
      type: 'PURCHASE',
      date: today,
      warehouseId: '1',
      partyName: 'Nhà cung cấp đã cập nhật',
      paymentStatus: 'Đã thanh toán',
      productId: String(productId),
      quantity: '10',
      unitPrice: '1000',
      description: 'Phiếu nhập đã chỉnh sửa',
    },
  );
  assert.equal(purchaseEditResponse.status, 302);
  assert.deepEqual(
    db
      .prepare(
        `SELECT d.party_name, t.amount, t.description
         FROM inventory_documents d
         JOIN transactions t ON t.id = d.transaction_id
         WHERE d.id = ?`,
      )
      .get(purchaseDocument.id),
    {
      party_name: 'Nhà cung cấp đã cập nhật',
      amount: 10000,
      description: 'Phiếu nhập đã chỉnh sửa',
    },
  );

  const approvePurchaseResponse = await postForm(
    baseUrl,
    `/transactions/${purchaseDocument.transaction_id}/approve`,
    managerCookie,
    managerCsrfToken,
  );

  assert.equal(approvePurchaseResponse.status, 302);
  assert.deepEqual(
    db.prepare('SELECT stock_quantity, cost_price FROM products WHERE id = ?')
      .get(productId),
    { stock_quantity: 10, cost_price: 1000 },
  );

  const accountantSaleProductId = Number(
    db
      .prepare(
        `INSERT INTO products
          (sku, name, category, unit, cost_price, sale_price, stock_quantity)
         VALUES ('ACCOUNTANT-SALE-001', 'Hàng bán tự duyệt', 'Khác', 'Cái',
           100, 200, 2)`,
      )
      .run().lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO product_warehouse_stock (product_id, warehouse_id, quantity)
     VALUES (?, 1, 2), (?, 2, 0)`,
  ).run(accountantSaleProductId, accountantSaleProductId);
  const accountantSaleResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    accountantCookie,
    accountantCsrfToken,
    {
      type: 'SALE',
      date: today,
      warehouseId: '1',
      paymentStatus: 'Đã thanh toán',
      productId: String(accountantSaleProductId),
      quantity: '2',
      unitPrice: '200',
    },
  );
  assert.equal(accountantSaleResponse.status, 302);
  assert.deepEqual(
    db
      .prepare(
        `SELECT t.approval_status AS transaction_status, t.reviewed_by,
          d.approval_status AS document_status, p.stock_quantity,
          s.quantity AS warehouse_quantity
         FROM transactions t
         JOIN inventory_documents d ON d.transaction_id = t.id
         JOIN products p ON p.id = ?
         JOIN product_warehouse_stock s ON s.product_id = p.id AND s.warehouse_id = 1
         WHERE d.document_type = 'SALE' AND d.created_by = ?
         ORDER BY d.id DESC LIMIT 1`,
      )
      .get(accountantSaleProductId, accountantId),
    {
      transaction_status: 'APPROVED',
      reviewed_by: accountantId,
      document_status: 'APPROVED',
      stock_quantity: 0,
      warehouse_quantity: 0,
    },
  );

  const secondWarehouseId = db
    .prepare("SELECT id FROM warehouses WHERE name = 'Kho TP HCM'")
    .get().id;
  const saleWithoutLocalStockResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    managerCookie,
    managerCsrfToken,
    {
      type: 'SALE',
      date: today,
      warehouseId: String(secondWarehouseId),
      paymentStatus: 'Đã thanh toán',
      productId: String(productId),
      quantity: '1',
      unitPrice: '500',
    },
  );
  assert.equal(saleWithoutLocalStockResponse.status, 409);

  const saleResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    managerCookie,
    managerCsrfToken,
    {
      type: 'SALE',
      date: today,
      warehouseId: '1',
      partyName: 'Khách mua thử',
      customerId: '',
      paymentStatus: 'Công nợ',
      productId: String(productId),
      quantity: '2',
      unitPrice: '500',
    },
  );
  const saleDocument = db
    .prepare(
      `SELECT d.id, d.approval_status, t.id AS transaction_id,
        t.type, t.amount, t.payment_status, t.approval_status AS transaction_status
       FROM inventory_documents d
       JOIN transactions t ON t.id = d.transaction_id
       WHERE d.document_type = 'SALE' AND d.party_name = 'Khách mua thử'`,
    )
    .get();

  assert.equal(saleResponse.status, 302);
  assert.equal(saleDocument.approval_status, 'PENDING');
  assert.equal(saleDocument.type, 'THU');
  assert.equal(saleDocument.amount, 1000);
  assert.deepEqual(
    db
      .prepare(
        `SELECT unit_price, discount_per_unit FROM inventory_document_items
         WHERE document_id = ?`,
      )
      .get(saleDocument.id),
    { unit_price: 500, discount_per_unit: 0 },
  );
  assert.equal(saleDocument.payment_status, 'Công nợ');
  assert.equal(saleDocument.transaction_status, 'PENDING');
  assert.equal(
    db.prepare('SELECT stock_quantity FROM products WHERE id = ?')
      .get(productId).stock_quantity,
    10,
  );

  const depositFields = {
    type: 'SALE',
    date: today,
    warehouseId: '1',
    partyName: 'Khách đặt cọc',
    customerId: '',
    paymentStatus: 'Đã đặt cọc',
    productId: String(productId),
    quantity: '1',
    unitPrice: '5.000',
  };
  const missingDepositResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    managerCookie,
    managerCsrfToken,
    depositFields,
  );
  assert.equal(missingDepositResponse.status, 400);
  const zeroDepositResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    managerCookie,
    managerCsrfToken,
    { ...depositFields, depositAmount: '0' },
  );
  assert.equal(zeroDepositResponse.status, 400);
  const excessiveDepositResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    managerCookie,
    managerCsrfToken,
    { ...depositFields, depositAmount: '5001' },
  );
  assert.equal(excessiveDepositResponse.status, 400);

  const createDepositResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    managerCookie,
    managerCsrfToken,
    { ...depositFields, depositAmount: '2.000' },
  );
  const depositDocument = db
    .prepare(
      `SELECT d.id, d.deposit_amount, d.payment_status,
        t.amount, t.payment_status AS transaction_payment_status
       FROM inventory_documents d
       JOIN transactions t ON t.id = d.transaction_id
       WHERE d.document_type = 'SALE' AND d.party_name = 'Khách đặt cọc'`,
    )
    .get();
  assert.equal(createDepositResponse.status, 302);
  assert.deepEqual(depositDocument, {
    id: depositDocument.id,
    deposit_amount: 2000,
    payment_status: 'Công nợ',
    amount: 2000,
    transaction_payment_status: 'Đã thanh toán',
  });
  const updateDepositResponse = await postForm(
    baseUrl,
    `/inventory/documents/${depositDocument.id}`,
    managerCookie,
    managerCsrfToken,
    { ...depositFields, depositAmount: '2.500' },
  );
  assert.equal(updateDepositResponse.status, 302);
  assert.deepEqual(
    db
      .prepare(
        `SELECT d.deposit_amount, t.amount, t.payment_status
         FROM inventory_documents d
         JOIN transactions t ON t.id = d.transaction_id
         WHERE d.id = ?`,
      )
      .get(depositDocument.id),
    {
      deposit_amount: 2500,
      amount: 2500,
      payment_status: 'Đã thanh toán',
    },
  );
  const inventoryDocumentsResponse = await fetch(
    `${baseUrl}/inventory?tab=documents`,
    { headers: { cookie: managerCookie } },
  );
  assert.match(await inventoryDocumentsResponse.text(), /Còn phải thanh toán: 2\.500/);

  const saleEditResponse = await postForm(
    baseUrl,
    `/inventory/documents/${saleDocument.id}`,
    accountantCookie,
    accountantCsrfToken,
    {
      type: 'SALE',
      date: today,
      warehouseId: '1',
      partyName: 'Khách mua thử',
      paymentStatus: 'Công nợ',
      productId: String(productId),
      quantity: '2',
      unitPrice: '600',
      description: 'Đơn bán đã chỉnh sửa',
    },
  );
  assert.equal(saleEditResponse.status, 302);
  assert.deepEqual(
    db
      .prepare(
        `SELECT t.amount, t.description, t.approval_status AS transaction_approval_status,
          d.approval_status,
          i.unit_price, i.discount_per_unit
         FROM transactions t
         JOIN inventory_documents d ON d.transaction_id = t.id
         JOIN inventory_document_items i ON i.document_id = d.id
         WHERE t.id = ?`,
      )
      .get(saleDocument.transaction_id),
    {
      amount: 1200,
      description: 'Đơn bán đã chỉnh sửa',
      transaction_approval_status: 'APPROVED',
      approval_status: 'APPROVED',
      unit_price: 600,
      discount_per_unit: 0,
    },
  );
  assert.equal(
    db.prepare('SELECT stock_quantity FROM products WHERE id = ?')
      .get(productId).stock_quantity,
    8,
  );

  const pendingSaleCashbookResponse = await fetch(
    `${baseUrl}/transactions?type=THU`,
    { headers: { cookie: accountantCookie } },
  );
  const pendingSaleCashbookHtml = await pendingSaleCashbookResponse.text();
  assert.doesNotMatch(
    pendingSaleCashbookHtml,
    new RegExp(`aria-label="Sửa phiếu #${saleDocument.transaction_id}"`),
  );

  const insufficientSaleResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    managerCookie,
    managerCsrfToken,
    {
      type: 'SALE',
      date: today,
      warehouseId: '1',
      partyName: 'Đơn vượt tồn',
      paymentStatus: 'Đã thanh toán',
      productId: String(productId),
      quantity: '11',
      unitPrice: '500',
    },
  );

  assert.equal(insufficientSaleResponse.status, 409);

  const cashierCookie = await login(
    baseUrl,
    'inventory.cashier',
    cashierPassword,
  );
  const cashierInventoryResponse = await fetch(`${baseUrl}/inventory`, {
    headers: { cookie: cashierCookie },
  });
  const cashierInventoryHtml = await cashierInventoryResponse.text();
  const cashierCsrfToken = extractCsrfToken(cashierInventoryHtml);
  const cashierProductResponse = await postForm(
    baseUrl,
    '/inventory/products',
    cashierCookie,
    cashierCsrfToken,
    {
      name: 'Không được tạo',
      category: 'Phụ kiện',
      unit: 'Bộ',
      costPrice: '1',
      salePrice: '2',
    },
  );
  const cashierOptionResponse = await postForm(
    baseUrl,
    '/inventory/options/categories',
    cashierCookie,
    cashierCsrfToken,
    { name: 'Danh mục không được phép' },
  );

  assert.equal(cashierInventoryResponse.status, 200);
  assert.match(cashierInventoryHtml, /Sản phẩm kiểm tra tồn/);
  assert.match(cashierInventoryHtml, /8 Bộ/);
  assert.doesNotMatch(
    cashierInventoryHtml,
    /Giá vốn|Lãi gộp|Giá trị tồn|1\.000 ₫|10\.000 ₫/,
  );
  assert.equal(cashierProductResponse.status, 403);
  assert.equal(cashierOptionResponse.status, 403);
  const cashierDocumentResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    cashierCookie,
    cashierCsrfToken,
    {
      type: 'PURCHASE',
      date: today,
      partyName: 'Không được nhập kho',
      paymentStatus: 'Đã thanh toán',
      productId: String(productId),
      quantity: '1',
      unitPrice: '1',
    },
  );
  assert.equal(cashierDocumentResponse.status, 403);

  const cashierTransactionsResponse = await fetch(
    `${baseUrl}/transactions?type=CHI`,
    { headers: { cookie: cashierCookie } },
  );
  const cashierTransactionsHtml = await cashierTransactionsResponse.text();
  const cashierCsvResponse = await fetch(
    `${baseUrl}/transactions/export.csv?type=CHI`,
    { headers: { cookie: cashierCookie } },
  );
  const cashierCsv = await cashierCsvResponse.text();
  const purchaseCsvRow = cashierCsv
    .split(/\r?\n/)
    .find((row) => row.startsWith(`"${purchaseDocument.transaction_id}"`));
  const cashierDashboardResponse = await fetch(`${baseUrl}/`, {
    headers: { cookie: cashierCookie },
  });
  const cashierDashboardHtml = await cashierDashboardResponse.text();

  assert.equal(cashierTransactionsResponse.status, 200);
  assert.doesNotMatch(cashierTransactionsHtml, /10\.000 ₫/);
  assert.match(cashierTransactionsHtml, /Bảo mật/);
  assert.ok(purchaseCsvRow);
  assert.equal(purchaseCsvRow.split('","')[2], '');
  assert.match(purchaseCsvRow, /Chi phí nhập kho/);
  assert.equal(cashierDashboardResponse.status, 200);
  assert.doesNotMatch(
    cashierDashboardHtml,
    /Lợi nhuận ròng|Tổng chi đã thanh toán/,
  );
  assert.match(cashierDashboardHtml, /data-expenses="\[\]"/);

  const accountantInventoryResponse = await fetch(`${baseUrl}/inventory`, {
    headers: { cookie: accountantCookie },
  });
  const accountantInventoryHtml = await accountantInventoryResponse.text();

  assert.equal(accountantInventoryResponse.status, 200);
  assert.match(accountantInventoryHtml, /Giá vốn/);
  assert.match(accountantInventoryHtml, /Lãi gộp/);

  const approveSaleResponse = await postForm(
    baseUrl,
    `/transactions/${saleDocument.transaction_id}/approve`,
    managerCookie,
    managerCsrfToken,
  );
  const approvedSale = db
    .prepare(
      `SELECT d.approval_status, t.approval_status AS transaction_status
       FROM inventory_documents d
       JOIN transactions t ON t.id = d.transaction_id
       WHERE d.id = ?`,
    )
    .get(saleDocument.id);

  assert.equal(approveSaleResponse.status, 409);
  assert.deepEqual(approvedSale, {
    approval_status: 'APPROVED',
    transaction_status: 'APPROVED',
  });
  assert.equal(
    db
      .prepare(
        `SELECT unit_cost FROM inventory_document_items
         WHERE document_id = ?`,
      )
      .get(saleDocument.id).unit_cost,
    1000,
  );
  assert.equal(
    db
      .prepare(
        `SELECT SUM(ROUND(
           quantity * (unit_price - discount_per_unit - unit_cost), 0
         )) AS gross_profit
         FROM inventory_document_items
         WHERE document_id = ?`,
      )
      .get(saleDocument.id).gross_profit,
    -800,
  );
  assert.equal(
    db.prepare('SELECT stock_quantity FROM products WHERE id = ?')
      .get(productId).stock_quantity,
    8,
  );

  const linkedTransactionEditResponse = await postForm(
    baseUrl,
    `/transactions/${saleDocument.transaction_id}`,
    adminCookie,
    adminCsrfToken,
    {
      type: 'THU',
      amount: '1',
      category: 'Bán hàng',
      description: 'Sửa ngoài kho',
      transactionDate: today,
      paymentStatus: 'Công nợ',
      customerId: '',
    },
  );
  const financeTransactionDeleteResponse = await postForm(
    baseUrl,
    `/transactions/${saleDocument.transaction_id}/delete`,
    adminCookie,
    adminCsrfToken,
  );
  const approvedInventoryDocumentEditResponse = await postForm(
    baseUrl,
    `/inventory/documents/${saleDocument.id}`,
    managerCookie,
    managerCsrfToken,
    {
      type: 'SALE',
      date: today,
      warehouseId: '1',
      paymentStatus: 'Công nợ',
      productId: String(productId),
      quantity: '2',
      unitPrice: '600',
    },
  );

  assert.equal(linkedTransactionEditResponse.status, 403);
  assert.equal(financeTransactionDeleteResponse.status, 409);
  assert.equal(approvedInventoryDocumentEditResponse.status, 409);

  const warehouseIds = db
    .prepare('SELECT id FROM warehouses ORDER BY id')
    .all()
    .map((warehouse) => warehouse.id);
  const oversizedTransferResponse = await postForm(
    baseUrl,
    '/inventory/transfers',
    managerCookie,
    managerCsrfToken,
    {
      date: today,
      sourceWarehouseId: String(warehouseIds[0]),
      destinationWarehouseId: String(warehouseIds[1]),
      productId: String(productId),
      quantity: '8',
    },
  );
  assert.equal(oversizedTransferResponse.status, 409);

  const transferResponse = await postForm(
    baseUrl,
    '/inventory/transfers',
    managerCookie,
    managerCsrfToken,
    {
      date: today,
      sourceWarehouseId: String(warehouseIds[0]),
      destinationWarehouseId: String(warehouseIds[1]),
      note: 'Bổ sung kho TP HCM',
      productId: String(productId),
      quantity: '3',
    },
  );
  assert.equal(transferResponse.status, 302);
  const pendingTransfer = db
    .prepare(
      `SELECT id, approval_status FROM inventory_transfers
       WHERE note = 'Bổ sung kho TP HCM'`,
    )
    .get();
  assert.equal(pendingTransfer.approval_status, 'PENDING');
  const pendingTransferPage = await fetch(
    `${baseUrl}/inventory?tab=transfers`,
    { headers: { cookie: managerCookie } },
  );
  const pendingTransferHtml = await pendingTransferPage.text();
  assert.match(
    pendingTransferHtml,
    new RegExp(`action="/inventory/transfers/${pendingTransfer.id}/receive"`),
  );
  assert.match(pendingTransferHtml, /Tạo phiếu nhập nhận/);
  assert.deepEqual(
    db
      .prepare(
        `SELECT warehouse_id, quantity FROM product_warehouse_stock
         WHERE product_id = ? ORDER BY warehouse_id`,
      )
      .all(productId),
    [
      { warehouse_id: warehouseIds[0], quantity: 8 },
      { warehouse_id: warehouseIds[1], quantity: 0 },
    ],
  );
  const receiveTransferResponse = await postForm(
    baseUrl,
    `/inventory/transfers/${pendingTransfer.id}/receive`,
    managerCookie,
    managerCsrfToken,
  );
  assert.equal(receiveTransferResponse.status, 302);
  const transferReceipt = db
    .prepare(
      `SELECT id, approval_status FROM inventory_transfer_receipts
       WHERE transfer_id = ?`,
    )
    .get(pendingTransfer.id);
  assert.equal(transferReceipt.approval_status, 'PENDING');
  const receiptPage = await fetch(`${baseUrl}/inventory?tab=transfers`, {
    headers: { cookie: managerCookie },
  });
  assert.match(
    await receiptPage.text(),
    new RegExp(
      `action="/inventory/transfer-receipts/${transferReceipt.id}/approve"`,
    ),
  );
  assert.deepEqual(
    db
      .prepare(
        `SELECT warehouse_id, quantity FROM product_warehouse_stock
         WHERE product_id = ? ORDER BY warehouse_id`,
      )
      .all(productId),
    [
      { warehouse_id: warehouseIds[0], quantity: 8 },
      { warehouse_id: warehouseIds[1], quantity: 0 },
    ],
  );
  const approveReceiptResponse = await postForm(
    baseUrl,
    `/inventory/transfer-receipts/${transferReceipt.id}/approve`,
    managerCookie,
    managerCsrfToken,
  );
  assert.equal(approveReceiptResponse.status, 302);
  assert.deepEqual(
    db
      .prepare(
        `SELECT t.approval_status, t.reviewed_by,
          r.approval_status AS receipt_approval_status,
          r.reviewed_by AS receipt_reviewed_by
         FROM inventory_transfers t
         JOIN inventory_transfer_receipts r ON r.transfer_id = t.id
         WHERE t.id = ?`,
      )
      .get(pendingTransfer.id),
    {
      approval_status: 'APPROVED',
      reviewed_by: db
        .prepare("SELECT id FROM users WHERE username = 'inventory.manager'")
        .get().id,
      receipt_approval_status: 'APPROVED',
      receipt_reviewed_by: db
        .prepare("SELECT id FROM users WHERE username = 'inventory.manager'")
        .get().id,
    },
  );
  const repeatedApproveReceiptResponse = await postForm(
    baseUrl,
    `/inventory/transfer-receipts/${transferReceipt.id}/approve`,
    managerCookie,
    managerCsrfToken,
  );
  assert.equal(repeatedApproveReceiptResponse.status, 409);
  const deleteUsedWarehouseResponse = await postForm(
    baseUrl,
    `/inventory/warehouses/${warehouseIds[0]}/delete`,
    managerCookie,
    managerCsrfToken,
  );
  assert.equal(deleteUsedWarehouseResponse.status, 409);
  assert.deepEqual(
    db
      .prepare(
        `SELECT warehouse_id, quantity FROM product_warehouse_stock
         WHERE product_id = ? ORDER BY warehouse_id`,
      )
      .all(productId),
    [
      { warehouse_id: warehouseIds[0], quantity: 5 },
      { warehouse_id: warehouseIds[1], quantity: 3 },
    ],
  );
  assert.equal(
    db.prepare('SELECT stock_quantity FROM products WHERE id = ?')
      .get(productId).stock_quantity,
    8,
  );
  const transferPage = await fetch(`${baseUrl}/inventory?tab=transfers`, {
    headers: { cookie: managerCookie },
  });
  const transferHtml = await transferPage.text();
  assert.equal(transferPage.status, 200);
  assert.match(transferHtml, /Bổ sung kho TP HCM/);
  assert.match(transferHtml, /Kho Hà Nội/);
  assert.match(transferHtml, /Kho TP HCM/);
});

test('preserves CRM records and inventory options during migrations', () => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'internal-crm-finance-migration-test-'),
  );
  const legacyDatabasePath = path.join(
    temporaryDirectory,
    'database.sqlite',
  );
  const legacyDb = new Database(legacyDatabasePath);

  legacyDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Tiềm năng',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      amount INTEGER NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      transaction_date TEXT NOT NULL,
      payment_status TEXT NOT NULL DEFAULT 'Đã thanh toán',
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO users (username, password_hash, full_name)
      VALUES ('admin', 'existing-hash', 'Quản trị viên');
    INSERT INTO customers (name) VALUES ('Khách hàng cũ');
    INSERT INTO transactions
      (type, amount, category, transaction_date, customer_id)
      VALUES ('THU', 2000, 'Bán hàng', '2026-11-26', 1);
  `);
  legacyDb.close();

  let migratedDb = createDatabase({
    adminPass,
    adminUser,
    databasePath: temporaryDirectory,
  });

  try {
    assert.deepEqual(
      migratedDb
        .prepare(
          `SELECT u.role, t.approval_status, t.amount,
            c.name AS customer_name
           FROM users u
           JOIN transactions t ON t.customer_id = 1
           JOIN customers c ON c.id = t.customer_id`,
        )
        .get(),
      {
        role: 'admin',
        approval_status: 'APPROVED',
        amount: 2000,
        customer_name: 'Khách hàng cũ',
      },
    );
    migratedDb.prepare(
      "DELETE FROM inventory_categories WHERE name = 'Thiết bị'",
    ).run();
    migratedDb.prepare("DELETE FROM inventory_units WHERE name = 'Mét'").run();
    migratedDb.prepare(
      `INSERT INTO products
        (sku, name, category, unit, cost_price, sale_price, stock_quantity)
       VALUES ('LEGACY-001', 'Hàng cũ', 'Nhóm cũ', 'Thùng carton', 10, 20, 7)`,
    ).run();
    migratedDb.close();
    migratedDb = createDatabase({
      adminPass,
      adminUser,
      databasePath: temporaryDirectory,
    });

    assert.equal(
      migratedDb
        .prepare("SELECT 1 FROM inventory_categories WHERE name = 'Thiết bị'")
        .get(),
      undefined,
    );
    assert.equal(
      migratedDb
        .prepare("SELECT 1 FROM inventory_units WHERE name = 'Mét'")
        .get(),
      undefined,
    );
    assert.ok(
      migratedDb
        .prepare("SELECT 1 FROM inventory_categories WHERE name = 'Nhóm cũ'")
        .get(),
    );
    assert.ok(
      migratedDb
        .prepare("SELECT 1 FROM inventory_units WHERE name = 'Thùng carton'")
        .get(),
    );
    assert.deepEqual(
      migratedDb
        .prepare(
          `SELECT w.name, s.quantity
           FROM product_warehouse_stock s
           JOIN warehouses w ON w.id = s.warehouse_id
           JOIN products p ON p.id = s.product_id
           WHERE p.sku = 'LEGACY-001'`,
        )
        .get(),
      { name: 'Kho Hà Nội', quantity: 7 },
    );
    assert.deepEqual(
      migratedDb
        .prepare("SELECT category, unit FROM products WHERE sku = 'LEGACY-001'")
        .get(),
      { category: 'Nhóm cũ', unit: 'Thùng carton' },
    );
    const hoChiMinhWarehouseId = migratedDb
      .prepare("SELECT id FROM warehouses WHERE name = 'Kho TP HCM'")
      .get().id;
    migratedDb
      .prepare('DELETE FROM product_warehouse_stock WHERE warehouse_id = ?')
      .run(hoChiMinhWarehouseId);
    migratedDb
      .prepare('DELETE FROM warehouses WHERE id = ?')
      .run(hoChiMinhWarehouseId);
    migratedDb.close();
    migratedDb = createDatabase({
      adminPass,
      adminUser,
      databasePath: temporaryDirectory,
    });
    assert.deepEqual(
      migratedDb.prepare('SELECT name FROM warehouses ORDER BY id').all(),
      [{ name: 'Kho Hà Nội' }],
    );
  } finally {
    migratedDb.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test('validates ISO transaction dates and protects CSV from formula injection', () => {
  assert.equal(isValidDate('2026-02-28'), true);
  assert.equal(isValidDate('2026-02-30'), false);
  assert.equal(isValidDate('28/02/2026'), false);
  assert.equal(escapeCsvCell('=HYPERLINK("https://example.com")'), '"\'=HYPERLINK(""https://example.com"")"');
  assert.equal(escapeCsvCell('Công ty "An Bình"'), '"Công ty ""An Bình"""');
});

test('limits Sale access to owned, public, and shared customers and hides finance costs', async (context) => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'internal-crm-sale-role-test-'),
  );
  const db = createDatabase({
    adminPass,
    adminUser,
    databasePath: temporaryDirectory,
  });
  const server = createApp(db).listen(0, '127.0.0.1');

  context.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  await new Promise((resolve) => server.once('listening', resolve));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const adminCookie = await login(baseUrl, adminUser, adminPass);
  const adminCsrfToken = await getCsrfToken(
    baseUrl,
    adminCookie,
    '/customers',
  );
  const salePassword = 'sale-password-123';
  const otherSalePassword = 'sale-password-456';

  assert.ok(require('../src/db').USER_ROLES.includes('sale'));
  await postForm(baseUrl, '/users', adminCookie, adminCsrfToken, {
    fullName: 'Nhân viên Sale Một',
    username: 'sale.one',
    password: salePassword,
    role: 'sale',
  });
  const usersPageResponse = await fetch(`${baseUrl}/users`, {
    headers: { cookie: adminCookie },
  });
  const usersPageHtml = await usersPageResponse.text();
  assert.match(usersPageHtml, /Sale/);
  await postForm(baseUrl, '/users', adminCookie, adminCsrfToken, {
    fullName: 'Nhân viên Sale Hai',
    username: 'sale.two',
    password: otherSalePassword,
    role: 'sale',
  });

  const saleId = db
    .prepare("SELECT id FROM users WHERE username = 'sale.one'")
    .get().id;
  const otherSaleId = db
    .prepare("SELECT id FROM users WHERE username = 'sale.two'")
    .get().id;
  const saleCookie = await login(baseUrl, 'sale.one', salePassword);
  const otherSaleCookie = await login(
    baseUrl,
    'sale.two',
    otherSalePassword,
  );
  const saleCsrfToken = await getCsrfToken(
    baseUrl,
    saleCookie,
    '/customers',
  );
  const today = new Date().toISOString().slice(0, 10);
  const publicCustomerId = Number(
    db
      .prepare(
        `INSERT INTO customers (name, is_public)
         VALUES ('Khách hàng công khai kiểm thử', 1)`,
      )
      .run().lastInsertRowid,
  );
  const createOwnCustomer = await postForm(
    baseUrl,
    '/customers',
    saleCookie,
    saleCsrfToken,
    {
      name: 'Khách hàng Sale Một nhập',
      status: 'Tiềm năng',
    },
  );
  const createOtherCustomer = await postForm(
    baseUrl,
    '/customers',
    otherSaleCookie,
    await getCsrfToken(baseUrl, otherSaleCookie, '/customers'),
    {
      name: 'Khách hàng Sale Hai nhập',
      status: 'Tiềm năng',
    },
  );
  const ownCustomer = db
    .prepare("SELECT id, owner_id, is_public FROM customers WHERE name = ?")
    .get('Khách hàng Sale Một nhập');
  const otherCustomer = db
    .prepare("SELECT id, owner_id, is_public FROM customers WHERE name = ?")
    .get('Khách hàng Sale Hai nhập');

  assert.equal(createOwnCustomer.status, 302);
  assert.equal(createOtherCustomer.status, 302);
  assert.deepEqual(ownCustomer, {
    id: ownCustomer.id,
    owner_id: saleId,
    is_public: 0,
  });
  assert.equal(otherCustomer.owner_id, otherSaleId);

  let saleCustomersResponse = await fetch(`${baseUrl}/customers`, {
    headers: { cookie: saleCookie },
  });
  let saleCustomersHtml = await saleCustomersResponse.text();
  assert.match(saleCustomersHtml, /Khách hàng Sale Một nhập/);
  assert.match(saleCustomersHtml, /Khách hàng công khai kiểm thử/);
  assert.doesNotMatch(saleCustomersHtml, /Khách hàng Sale Hai nhập/);

  const inaccessibleDetailsResponse = await fetch(
    `${baseUrl}/customers/${otherCustomer.id}/details`,
    { headers: { cookie: saleCookie } },
  );
  assert.equal(inaccessibleDetailsResponse.status, 403);

  const unauthorizedShareResponse = await postForm(
    baseUrl,
    `/customers/${otherCustomer.id}/share`,
    saleCookie,
    saleCsrfToken,
    { userId: String(saleId) },
  );
  assert.equal(unauthorizedShareResponse.status, 403);

  const shareResponse = await postForm(
    baseUrl,
    `/customers/${otherCustomer.id}/share`,
    adminCookie,
    adminCsrfToken,
    { userId: String(saleId) },
  );
  assert.equal(shareResponse.status, 302);
  saleCustomersResponse = await fetch(`${baseUrl}/customers`, {
    headers: { cookie: saleCookie },
  });
  saleCustomersHtml = await saleCustomersResponse.text();
  assert.match(saleCustomersHtml, /Khách hàng Sale Hai nhập/);

  const otherTransactionId = Number(
    db
      .prepare(
        `INSERT INTO transactions
          (type, amount, category, description, transaction_date,
           payment_status, customer_id, approval_status, created_by)
         VALUES ('THU', 6789, 'Bán hàng', 'Giao dịch của Sale Hai', ?,
           'Đã thanh toán', ?, 'PENDING', ?)`,
      )
      .run(today, otherCustomer.id, otherSaleId).lastInsertRowid,
  );
  const createTransactionResponse = await postForm(
    baseUrl,
    '/transactions',
    saleCookie,
    saleCsrfToken,
    {
      type: 'THU',
      amount: '12345',
      category: 'Dịch vụ',
      description: 'Giao dịch của Sale Một',
      transactionDate: today,
      paymentStatus: 'Đã thanh toán',
      customerId: String(otherCustomer.id),
    },
  );
  const ownTransaction = db
    .prepare(
      `SELECT approval_status, created_by FROM transactions
       WHERE description = 'Giao dịch của Sale Một'`,
    )
    .get();
  const saleTransactionsResponse = await fetch(`${baseUrl}/transactions`, {
    headers: { cookie: saleCookie },
  });
  const saleTransactionsHtml = await saleTransactionsResponse.text();
  const saleCsvResponse = await fetch(
    `${baseUrl}/transactions/export.csv`,
    { headers: { cookie: saleCookie } },
  );
  const saleCsv = await saleCsvResponse.text();

  assert.equal(createTransactionResponse.status, 302);
  assert.deepEqual(ownTransaction, {
    approval_status: 'PENDING',
    created_by: saleId,
  });
  assert.match(saleTransactionsHtml, /Giao dịch của Sale Một/);
  assert.doesNotMatch(saleTransactionsHtml, /Giao dịch của Sale Hai/);
  assert.match(saleCsv, /Giao dịch của Sale Một/);
  assert.doesNotMatch(saleCsv, /Giao dịch của Sale Hai/);
  assert.equal(
    db.prepare('SELECT id FROM transactions WHERE id = ?').get(otherTransactionId)
      .id,
    otherTransactionId,
  );

  const productId = Number(
    db
      .prepare(
        `INSERT INTO products
          (sku, name, category, unit, cost_price, sale_price, stock_quantity)
         VALUES ('SALE-TEST-001', 'Sản phẩm Sale', 'Khác', 'Cái',
           987654321, 25000, 10)`,
      )
      .run().lastInsertRowid,
  );
  const hanoiWarehouseId = db
    .prepare("SELECT id FROM warehouses WHERE name = 'Kho Hà Nội'")
    .get().id;
  db.prepare(
    `INSERT INTO product_warehouse_stock (product_id, warehouse_id, quantity)
     VALUES (?, ?, 10)`,
  ).run(productId, hanoiWarehouseId);
  const inventoryResponse = await fetch(`${baseUrl}/inventory`, {
    headers: { cookie: saleCookie },
  });
  const inventoryHtml = await inventoryResponse.text();
  const productDataMatch = inventoryHtml.match(/data-products="([^"]*)"/);
  const productData = productDataMatch
    ? productDataMatch[1]
        .replace(/&#34;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&#39;/g, "'")
    : '';
  assert.equal(inventoryResponse.status, 200);
  assert.match(inventoryHtml, /Tạo đơn xuất \/ bán/);
  assert.match(productData, /Sản phẩm Sale/);
  assert.doesNotMatch(productData, /costPrice|987654321/);
  assert.doesNotMatch(inventoryHtml, /987654321|Giá vốn|Lãi gộp/);

  const forbiddenPurchaseResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    saleCookie,
    saleCsrfToken,
    { type: 'PURCHASE' },
  );
  assert.equal(forbiddenPurchaseResponse.status, 403);

  const createSaleDocumentResponse = await postForm(
    baseUrl,
    '/inventory/documents',
    saleCookie,
    saleCsrfToken,
    {
      type: 'SALE',
      date: today,
      warehouseId: String(hanoiWarehouseId),
      paymentStatus: 'Đã thanh toán',
      customerId: String(otherCustomer.id),
      productId: String(productId),
      quantity: '1',
      unitPrice: '1',
    },
  );
  const createdSaleDocument = db
    .prepare(
      `SELECT d.id, d.created_by, d.approval_status, t.amount,
        t.approval_status AS transaction_status
       FROM inventory_documents d
       JOIN transactions t ON t.id = d.transaction_id
       WHERE d.created_by = ? AND d.customer_id = ?
       ORDER BY d.id DESC LIMIT 1`,
    )
    .get(saleId, otherCustomer.id);

  assert.equal(createSaleDocumentResponse.status, 302);
  assert.deepEqual(
    {
      created_by: createdSaleDocument.created_by,
      approval_status: createdSaleDocument.approval_status,
      amount: createdSaleDocument.amount,
      transaction_status: createdSaleDocument.transaction_status,
    },
    {
      created_by: saleId,
      approval_status: 'PENDING',
      amount: 1,
      transaction_status: 'PENDING',
    },
  );
  assert.equal(
    db
      .prepare(
        `SELECT unit_price FROM inventory_document_items
         WHERE document_id = ?`,
      )
      .get(createdSaleDocument.id).unit_price,
    1,
  );
  const editOwnSaleDocumentResponse = await postForm(
    baseUrl,
    `/inventory/documents/${createdSaleDocument.id}`,
    saleCookie,
    saleCsrfToken,
    {
      type: 'SALE',
      date: today,
      warehouseId: String(hanoiWarehouseId),
      paymentStatus: 'Đã thanh toán',
      customerId: String(otherCustomer.id),
      productId: String(productId),
      quantity: '1',
      unitPrice: '2',
      description: 'Đơn bán Sale đã sửa',
    },
  );
  assert.equal(editOwnSaleDocumentResponse.status, 302);
  assert.equal(
    db
      .prepare('SELECT amount FROM transactions WHERE id = ?')
      .get(
        db.prepare('SELECT transaction_id FROM inventory_documents WHERE id = ?')
          .get(createdSaleDocument.id).transaction_id,
      ).amount,
    2,
  );

  const dashboardResponse = await fetch(`${baseUrl}/`, {
    headers: { cookie: saleCookie },
    redirect: 'manual',
  });
  assert.equal(dashboardResponse.status, 302);
  assert.equal(dashboardResponse.headers.get('location'), '/customers');
});

test('uses transaction categories by type and removes customer links from expenses', async (context) => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'internal-crm-transaction-category-test-'),
  );
  const db = createDatabase({
    adminPass,
    adminUser,
    databasePath: temporaryDirectory,
  });
  const server = createApp(db).listen(0, '127.0.0.1');

  context.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  await new Promise((resolve) => server.once('listening', resolve));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const adminCookie = await login(baseUrl, adminUser, adminPass);
  const csrfToken = await getCsrfToken(
    baseUrl,
    adminCookie,
    '/transactions',
  );
  const customerId = db
    .prepare('SELECT id FROM customers ORDER BY id LIMIT 1')
    .get().id;
  const transactionDate = new Date().toISOString().slice(0, 10);
  const invalidExpenseResponse = await postForm(
    baseUrl,
    '/transactions',
    adminCookie,
    csrfToken,
    {
      type: 'CHI',
      amount: '15000',
      category: 'Bán hàng',
      description: 'Chi không được chọn danh mục thu',
      transactionDate,
      paymentStatus: 'Đã thanh toán',
      customerId: String(customerId),
    },
  );
  const createExpenseResponse = await postForm(
    baseUrl,
    '/transactions',
    adminCookie,
    csrfToken,
    {
      type: 'CHI',
      amount: '25000',
      category: 'Văn phòng',
      description: 'Chi văn phòng',
      transactionDate,
      paymentStatus: 'Đã thanh toán',
      customerId: String(customerId),
    },
  );
  const createIncomeResponse = await postForm(
    baseUrl,
    '/transactions',
    adminCookie,
    csrfToken,
    {
      type: 'THU',
      amount: '125000',
      category: 'Dịch vụ',
      description: 'Thu dịch vụ',
      transactionDate,
      paymentStatus: 'Đã thanh toán',
      customerId: String(customerId),
    },
  );
  const expense = db
    .prepare(
      `SELECT type, category, customer_id, approval_status
       FROM transactions WHERE description = 'Chi văn phòng'`,
    )
    .get();
  const transactionPage = await fetch(`${baseUrl}/transactions`, {
    headers: { cookie: adminCookie },
  });
  const transactionHtml = await transactionPage.text();
  const expensePage = await fetch(`${baseUrl}/transactions?type=CHI`, {
    headers: { cookie: adminCookie },
  });
  const expenseHtml = await expensePage.text();

  assert.equal(invalidExpenseResponse.status, 400);
  assert.equal(createExpenseResponse.status, 302);
  assert.equal(createIncomeResponse.status, 302);
  assert.match(expenseHtml, /data-default-transaction-type="CHI"/);
  assert.match(transactionHtml, /Tổng phiếu thu \(theo bộ lọc\)/);
  assert.match(transactionHtml, /\+125\.000/);
  assert.match(expenseHtml, /Tổng phiếu chi \(theo bộ lọc\)/);
  assert.match(expenseHtml, /−25\.000/);
  assert.deepEqual(expense, {
    type: 'CHI',
    category: 'Văn phòng',
    customer_id: null,
    approval_status: 'PENDING',
  });
  const categoriesMatch = transactionHtml.match(/data-categories="([^"]*)"/);
  const categoriesByType = JSON.parse(
    categoriesMatch[1]
      .replace(/&#34;/g, '"')
      .replace(/&amp;/g, '&'),
  );
  assert.deepEqual(categoriesByType, {
    THU: ['Bán hàng', 'Dịch vụ', 'Khác'],
    CHI: ['Lương thưởng', 'Văn phòng', 'Marketing', 'Khác'],
  });
});
