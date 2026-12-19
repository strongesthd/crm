(() => {
  const currencyFormatter = new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  });

  const getMoneyDigits = (value) => String(value ?? '').replace(/\D/g, '');
  const formatMoneyDigits = (value) =>
    getMoneyDigits(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const formatMoneyInput = (input) => {
    const value = input.value;
    const cursorPosition = input.selectionStart ?? value.length;
    const digitsBeforeCursor = getMoneyDigits(
      value.slice(0, cursorPosition),
    ).length;
    const formattedValue = formatMoneyDigits(value);
    input.value = formattedValue;

    if (document.activeElement === input) {
      let nextCursorPosition = 0;
      let digitCount = 0;

      while (
        nextCursorPosition < formattedValue.length &&
        digitCount < digitsBeforeCursor
      ) {
        if (/\d/.test(formattedValue[nextCursorPosition])) {
          digitCount += 1;
        }
        nextCursorPosition += 1;
      }

      while (formattedValue[nextCursorPosition] === '.') {
        nextCursorPosition += 1;
      }

      input.setSelectionRange(nextCursorPosition, nextCursorPosition);
    }
  };
  const getMoneyInputNumber = (input) =>
    Number(getMoneyDigits(input.value) || 0);
  const setMoneyInputValue = (input, value) => {
    input.value = formatMoneyDigits(value);
  };

  document.querySelectorAll('[data-money-input]').forEach(formatMoneyInput);
  document.addEventListener('input', (event) => {
    if (event.target.matches('[data-money-input]')) {
      formatMoneyInput(event.target);
    }
  });

  const getEffectiveSalePrice = (product, date) => {
    if (
      product.effectiveSalePriceDate === date &&
      product.effectiveSalePrice !== undefined
    ) {
      return Number(product.effectiveSalePrice);
    }

    const promotionIsActive =
      product.promotionType &&
      (!product.promotionStartDate || date >= product.promotionStartDate) &&
      (!product.promotionEndDate || date <= product.promotionEndDate);

    if (!promotionIsActive) {
      return Number(product.salePrice);
    }

    const salePrice = Number(product.salePrice);
    const promotionValue = Number(product.promotionValue);
    const discount =
      product.promotionType === 'percent'
        ? Math.round((salePrice * promotionValue) / 100)
        : Math.min(salePrice, promotionValue);

    return salePrice - discount;
  };

  const refreshIcons = () => {
    if (window.lucide) {
      window.lucide.createIcons();
    }
  };

  const showToast = (message, icon = 'success') => {
    if (!window.Swal) {
      return;
    }

    window.Swal.mixin({
      toast: true,
      position: 'top-end',
      showConfirmButton: false,
      timer: 2800,
      timerProgressBar: true,
    }).fire({ icon, title: message });
  };

  const flashElement = document.querySelector('[data-flash-message]');

  if (flashElement) {
    showToast(
      flashElement.dataset.flashMessage,
      flashElement.dataset.flashType === 'error' ? 'error' : 'success',
    );
  }

  document.querySelectorAll('[data-confirm-delete]').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();

      if (!window.Swal) {
        if (window.confirm(form.dataset.confirmMessage)) {
          form.submit();
        }

        return;
      }

      const result = await window.Swal.fire({
        title: 'Bạn chắc chắn chứ?',
        text: form.dataset.confirmMessage,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Xóa',
        cancelButtonText: 'Hủy',
        confirmButtonColor: '#e11d48',
        cancelButtonColor: '#64748b',
        reverseButtons: true,
      });

      if (result.isConfirmed) {
        form.submit();
      }
    });
  });

  const inventoryOptionsAutoOpen = document.getElementById(
    'inventory-options-auto-open',
  );
  if (inventoryOptionsAutoOpen) {
    inventoryOptionsAutoOpen.click();
  }

  const inventoryTabButtons = Array.from(
    document.querySelectorAll('[data-inventory-tab]'),
  );
  const activateInventoryTab = (activeButton) => {
    inventoryTabButtons.forEach((button) => {
      const isActive = button === activeButton;
      const panel = document.getElementById(button.getAttribute('aria-controls'));

      button.setAttribute('aria-selected', String(isActive));
      button.tabIndex = isActive ? 0 : -1;
      button.classList.toggle('border-indigo-600', isActive);
      button.classList.toggle('border-transparent', !isActive);
      button.classList.toggle('text-indigo-700', isActive);
      button.classList.toggle('text-slate-500', !isActive);
      if (panel) {
        panel.classList.toggle('hidden', !isActive);
      }
    });
  };

  inventoryTabButtons.forEach((button, index) => {
    button.addEventListener('click', () => activateInventoryTab(button));
    button.addEventListener('keydown', (event) => {
      let nextIndex;

      if (event.key === 'ArrowRight') {
        nextIndex = (index + 1) % inventoryTabButtons.length;
      } else if (event.key === 'ArrowLeft') {
        nextIndex =
          (index - 1 + inventoryTabButtons.length) %
          inventoryTabButtons.length;
      } else if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = inventoryTabButtons.length - 1;
      } else {
        return;
      }

      event.preventDefault();
      inventoryTabButtons[nextIndex].focus();
      activateInventoryTab(inventoryTabButtons[nextIndex]);
    });
  });

  const customerForm = document.getElementById('customer-form');

  if (customerForm) {
    const customerModalTitle = document.getElementById('customer-modal-title');
    const customerName = document.getElementById('customer-name');
    const customerPhone = document.getElementById('customer-phone');
    const customerEmail = document.getElementById('customer-email');
    const customerStatus = document.getElementById('customer-status');
    const customerNotes = document.getElementById('customer-notes');
    const customerPublic = document.getElementById('customer-public');

    document.querySelectorAll('[data-customer-create]').forEach((button) => {
      button.addEventListener('click', () => {
        customerForm.action = '/customers';
        customerForm.reset();
        if (customerPublic) customerPublic.checked = false;
        customerModalTitle.textContent = 'Thêm khách hàng';
      });
    });

    document.querySelectorAll('[data-customer-edit]').forEach((button) => {
      button.addEventListener('click', () => {
        const customer = JSON.parse(button.dataset.customerEdit);

        customerForm.action = `/customers/${customer.id}`;
        customerName.value = customer.name;
        customerPhone.value = customer.phone;
        customerEmail.value = customer.email;
        customerStatus.value = customer.status;
        customerNotes.value = customer.notes;
        if (customerPublic) customerPublic.checked = Boolean(customer.isPublic);
        customerModalTitle.textContent = 'Chỉnh sửa khách hàng';
      });
    });
  }

  const customerShareForm = document.getElementById('customer-share-form');
  if (customerShareForm) {
    const shareTitle = document.getElementById('customer-share-title');
    const shareCheckboxes = Array.from(
      customerShareForm.querySelectorAll('.customer-share-user'),
    );

    document.querySelectorAll('[data-customer-share]').forEach((button) => {
      button.addEventListener('click', () => {
        const customer = JSON.parse(button.dataset.customerShare);
        const sharedUserIds = new Set(customer.sharedUserIds);

        customerShareForm.action = `/customers/${customer.id}/share`;
        shareTitle.textContent = `Chia sẻ: ${customer.name}`;
        shareCheckboxes.forEach((checkbox) => {
          checkbox.checked = sharedUserIds.has(Number(checkbox.value));
        });
      });
    });
  }

  const inventoryTransferForm = document.getElementById(
    'inventory-transfer-form',
  );
  if (inventoryTransferForm) {
    const sourceWarehouseInput = document.getElementById('transfer-source');
    const destinationWarehouseInput = document.getElementById(
      'transfer-destination',
    );
    const transferDateInput = document.getElementById('transfer-date');
    const linesContainer = document.getElementById('inventory-transfer-lines');
    const lineTemplate = document.getElementById(
      'inventory-transfer-line-template',
    );
    const products = JSON.parse(
      document.getElementById('inventory-document-modal').dataset.products,
    );

    const updateTransferProductLabels = () => {
      linesContainer
        .querySelectorAll('.inventory-transfer-product')
        .forEach((select) => {
          Array.from(select.options).forEach((option) => {
            if (!option.value) return;
            const stockByWarehouse = JSON.parse(
              option.dataset.warehouseStocks || '{}',
            );
            option.textContent =
              `${option.dataset.name} (${option.dataset.sku}) · tồn ${stockByWarehouse[sourceWarehouseInput.value] || 0} ${option.dataset.unit}`;
          });
        });
    };

    const addTransferLine = () => {
      const line = lineTemplate.content.firstElementChild.cloneNode(true);
      const productSelect = line.querySelector('.inventory-transfer-product');
      products.forEach((product) => {
        const option = document.createElement('option');
        const quantity = product.warehouseStocks?.[sourceWarehouseInput.value] || 0;
        option.value = product.id;
        option.dataset.name = product.name;
        option.dataset.sku = product.sku;
        option.dataset.unit = product.unit;
        option.dataset.warehouseStocks = JSON.stringify(product.warehouseStocks || {});
        option.textContent =
          `${product.name} (${product.sku}) · tồn ${quantity} ${product.unit}`;
        productSelect.append(option);
      });
      line.querySelector('.inventory-transfer-remove').addEventListener('click', () => {
        line.remove();
      });
      linesContainer.append(line);
      refreshIcons();
    };

    sourceWarehouseInput.addEventListener('change', updateTransferProductLabels);
    destinationWarehouseInput.addEventListener('change', () => {
      if (destinationWarehouseInput.value === sourceWarehouseInput.value) {
        destinationWarehouseInput.value = Array.from(
          destinationWarehouseInput.options,
        ).find((option) => option.value !== sourceWarehouseInput.value)?.value || '';
      }
    });
    document
      .getElementById('inventory-transfer-add-line')
      .addEventListener('click', addTransferLine);
    inventoryTransferForm.addEventListener('submit', (event) => {
      const selectedProducts = Array.from(
        linesContainer.querySelectorAll('.inventory-transfer-product'),
      ).map((select) => select.value);
      if (sourceWarehouseInput.value === destinationWarehouseInput.value) {
        event.preventDefault();
        showToast('Kho xuất và kho nhận phải khác nhau.', 'error');
      } else if (
        selectedProducts.length === 0 ||
        new Set(selectedProducts).size !== selectedProducts.length
      ) {
        event.preventDefault();
        showToast('Chọn ít nhất một hàng hóa; mỗi hàng chỉ được chọn một lần.', 'error');
      }
    });
    transferDateInput.value = new Date().toISOString().slice(0, 10);
    addTransferLine();
  }

  const transactionForm = document.getElementById('transaction-form');

  if (transactionForm) {
    const modalTitle = document.getElementById('transaction-modal-title');
    const typeInput = document.getElementById('transaction-type');
    const amountInput = document.getElementById('transaction-amount');
    const amountLabel = document.getElementById('transaction-amount-label');
    const categoryInput = document.getElementById('transaction-category');
    const dateInput = document.getElementById('transaction-date');
    const documentTypeInput = document.getElementById(
      'transaction-document-type',
    );
    const documentDateInput = document.getElementById(
      'transaction-document-date',
    );
    const salesContainer = document.getElementById(
      'transaction-sales-container',
    );
    const salesLines = document.getElementById('transaction-sales-lines');
    const salesLineTemplate = document.getElementById(
      'transaction-sales-line-template',
    );
    const salesTitle = document.getElementById('transaction-sales-title');
    const salesHelp = document.getElementById('transaction-sales-help');
    const paymentStatusInput = document.getElementById(
      'transaction-payment-status',
    );
    const depositOption = paymentStatusInput.querySelector(
      'option[value="Đã đặt cọc"]',
    );
    const depositContainer = document.getElementById(
      'transaction-deposit-container',
    );
    const depositAmountInput = document.getElementById(
      'transaction-deposit-amount',
    );
    const orderTotal = document.getElementById('transaction-order-total');
    const orderRemaining = document.getElementById(
      'transaction-order-remaining',
    );
    const customerInput = document.getElementById('transaction-customer');
    const partyContainer = document.getElementById(
      'transaction-party-container',
    );
    const partyNameInput = document.getElementById('transaction-party-name');
    const warehouseContainer = document.getElementById(
      'transaction-warehouse-container',
    );
    const warehouseInput = document.getElementById('transaction-warehouse');
    const customerContainer = document.getElementById(
      'transaction-customer-container',
    );
    const descriptionInput = document.getElementById(
      'transaction-description',
    );
    const submitLabel = document.getElementById('transaction-submit-label');
    const categoriesByType = JSON.parse(categoryInput.dataset.categories);
    const canCreateSales = salesContainer.dataset.canCreateSales === 'true';
    const products = JSON.parse(salesContainer.dataset.products);
    let isEditing = false;
    let editingDocumentType = '';

    const updateSalesTotal = () => {
      const total = Array.from(
        salesLines.querySelectorAll('.transaction-sales-line'),
      ).reduce((sum, line) => {
        const quantity = Number(
          line.querySelector('.transaction-sale-quantity').value,
        );
        const price = getMoneyInputNumber(
          line.querySelector('.transaction-sale-price'),
        );

        return sum + (Number.isFinite(quantity * price)
          ? Math.round(quantity * price)
          : 0);
      }, 0);

      setMoneyInputValue(amountInput, total);
      if (orderTotal && orderRemaining) {
        const deposit = paymentStatusInput.value === 'Đã đặt cọc'
          ? getMoneyInputNumber(depositAmountInput)
          : 0;
        orderTotal.textContent = currencyFormatter.format(total);
        orderRemaining.textContent = currencyFormatter.format(
          Math.max(0, total - deposit),
        );
        depositAmountInput.max = String(total);
      }
      return total;
    };

    const addTransactionSaleLine = (existingItem = null) => {
      const line = salesLineTemplate.content.firstElementChild.cloneNode(true);
      const productSelect = line.querySelector('.transaction-sale-product');
      const quantityInput = line.querySelector('.transaction-sale-quantity');
      const priceInput = line.querySelector('.transaction-sale-price');
      const priceLabel = line.querySelector('.transaction-sale-price-label');
      const documentType = editingDocumentType || 'SALE';

      products.forEach((product) => {
        const option = document.createElement('option');
        option.value = product.id;
        const warehouseStock =
          product.warehouseStocks?.[warehouseInput.value] || 0;
        option.textContent =
          `${product.name} (${product.sku}) · tồn ${warehouseStock} ${product.unit}` +
          ` · bán ${currencyFormatter.format(getEffectiveSalePrice(product, dateInput.value))}`;
        option.dataset.name = product.name;
        option.dataset.sku = product.sku;
        option.dataset.unit = product.unit;
        option.dataset.stockQuantity = product.stockQuantity;
        option.dataset.warehouseStocks = JSON.stringify(product.warehouseStocks || {});
        if (product.costPrice !== undefined) {
          option.dataset.costPrice = product.costPrice;
        }
        option.dataset.salePrice = product.salePrice;
        option.dataset.effectiveSalePrice = product.effectiveSalePrice;
        option.dataset.effectiveSalePriceDate = product.effectiveSalePriceDate;
        option.dataset.promotionType = product.promotionType || '';
        option.dataset.promotionValue = product.promotionValue;
        option.dataset.promotionStartDate = product.promotionStartDate || '';
        option.dataset.promotionEndDate = product.promotionEndDate || '';
        productSelect.append(option);
      });

      productSelect.addEventListener('change', () => {
        const option = productSelect.selectedOptions[0];
        priceInput.value = option && option.value
          ? documentType === 'PURCHASE'
            ? option.dataset.costPrice || '0'
            : String(
                getEffectiveSalePrice(
                  {
                    salePrice: option.dataset.salePrice,
                    effectiveSalePrice: option.dataset.effectiveSalePrice,
                    effectiveSalePriceDate: option.dataset.effectiveSalePriceDate,
                    promotionType: option.dataset.promotionType,
                    promotionValue: option.dataset.promotionValue,
                    promotionStartDate: option.dataset.promotionStartDate,
                    promotionEndDate: option.dataset.promotionEndDate,
                  },
                  dateInput.value,
                ),
              )
          : '';
        formatMoneyInput(priceInput);
        priceInput.dataset.userEdited = 'false';
        updateSalesTotal();
      });
      priceLabel.textContent = documentType === 'PURCHASE'
        ? 'Giá nhập / đơn vị'
        : 'Giá bán / đơn vị';
      quantityInput.addEventListener('input', updateSalesTotal);
      priceInput.addEventListener('input', () => {
        priceInput.dataset.userEdited = 'true';
        updateSalesTotal();
      });
      line
        .querySelector('.transaction-sale-remove')
        .addEventListener('click', () => {
          line.remove();
          updateSalesTotal();
        });

      if (existingItem) {
        productSelect.value = String(existingItem.productId || '');
        quantityInput.value = existingItem.quantity;
        priceInput.value = existingItem.unitPrice;
        formatMoneyInput(priceInput);
        priceInput.dataset.userEdited = 'true';
      }

      salesLines.append(line);
      refreshIcons();
      updateSalesTotal();
    };

    const updateSalesMode = () => {
      const isDocumentEdit = isEditing && Boolean(editingDocumentType);
      const isLinkedSale =
        isDocumentEdit ||
        (!isEditing &&
          canCreateSales &&
          typeInput.value === 'THU' &&
          categoryInput.value === 'Bán hàng');
      const documentType = editingDocumentType || 'SALE';
      const isPurchaseEdit = isDocumentEdit && documentType === 'PURCHASE';
      const isDeposit = isLinkedSale &&
        !isPurchaseEdit &&
        paymentStatusInput.value === 'Đã đặt cọc';

      salesContainer.classList.toggle('hidden', !isLinkedSale);
      depositOption.disabled = !isLinkedSale || isPurchaseEdit;
      if (depositOption.disabled && paymentStatusInput.value === 'Đã đặt cọc') {
        paymentStatusInput.value = 'Công nợ';
      }
      depositContainer.classList.toggle(
        'hidden',
        !(isLinkedSale && !isPurchaseEdit && paymentStatusInput.value === 'Đã đặt cọc'),
      );
      depositAmountInput.required = isDeposit;
      depositAmountInput.disabled = !isLinkedSale || !isDeposit;
      typeInput.name = isLinkedSale ? '' : 'type';
      typeInput.disabled = isDocumentEdit;
      documentTypeInput.disabled = !isLinkedSale;
      documentTypeInput.value = documentType;
      dateInput.name = isLinkedSale ? '' : 'transactionDate';
      documentDateInput.disabled = !isLinkedSale;
      documentDateInput.value = dateInput.value;
      amountInput.name = isLinkedSale ? '' : 'amount';
      amountInput.required = !isLinkedSale;
      amountInput.readOnly = isLinkedSale;
      amountInput.min = isLinkedSale ? '0' : '1';
      amountLabel.innerHTML = isLinkedSale
        ? 'Tổng tiền (VNĐ)'
        : 'Số tiền (VNĐ) <span class="text-rose-500">*</span>';
      categoryInput.name = isLinkedSale ? '' : 'category';
      categoryInput.disabled = isDocumentEdit;
      partyContainer.classList.toggle('hidden', !isPurchaseEdit);
      partyNameInput.disabled = !isPurchaseEdit;
      warehouseContainer.classList.toggle('hidden', !isLinkedSale);
      warehouseInput.disabled = !isLinkedSale;
      warehouseInput.required = isLinkedSale;
      salesTitle.textContent = isPurchaseEdit ? 'Mặt hàng nhập' : 'Mặt hàng bán';
      salesHelp.textContent = isPurchaseEdit
        ? 'Giá nhập có thể chỉnh sửa. Phiếu chi và tồn kho chỉ cập nhật sau khi được duyệt.'
        : 'Giá bán hiện tại (đã áp khuyến mại) được điền sẵn và có thể chỉnh sửa. Tồn kho chỉ trừ sau khi quản lý duyệt.';
      salesLines
        .querySelectorAll('input, select')
        .forEach((input) => {
          input.disabled = !isLinkedSale;
        });

      if (!isEditing) {
        transactionForm.action = isLinkedSale
          ? '/inventory/documents'
          : '/transactions';
      }

      if (isLinkedSale && !isDocumentEdit && salesLines.childElementCount === 0) {
        addTransactionSaleLine();
      }

      submitLabel.textContent = isDocumentEdit
        ? 'Lưu chứng từ'
        : isLinkedSale
          ? 'Tạo đơn bán'
          : 'Tạo phiếu';
      if (isLinkedSale) {
        updateSalesTotal();
      }
    };

    const updateTransactionType = (selectedCategory = categoryInput.value) => {
      const categories = [...(categoriesByType[typeInput.value] || [])];
      const availableCategories =
        !canCreateSales && !isEditing && typeInput.value === 'THU'
          ? categories.filter((category) => category !== 'Bán hàng')
          : categories;
      if (
        isEditing &&
        editingDocumentType === 'PURCHASE' &&
        selectedCategory &&
        !availableCategories.includes(selectedCategory)
      ) {
        availableCategories.push(selectedCategory);
      }

      categoryInput.replaceChildren(
        ...availableCategories.map((category) => new Option(category, category)),
      );
      categoryInput.value = availableCategories.includes(selectedCategory)
        ? selectedCategory
        : availableCategories[0] || '';

      const isExpense = typeInput.value === 'CHI';
      customerContainer.classList.toggle('hidden', isExpense);
      customerInput.disabled = isExpense;
      if (isExpense) {
        customerInput.value = '';
      }

      updateSalesMode();
    };

    typeInput.addEventListener('change', () => updateTransactionType());
    categoryInput.addEventListener('change', updateSalesMode);
    paymentStatusInput.addEventListener('change', () => {
      updateSalesMode();
      updateSalesTotal();
    });
    warehouseInput.addEventListener('change', () => {
      salesLines.querySelectorAll('.transaction-sale-product').forEach((select) => {
        Array.from(select.options).forEach((option) => {
          if (!option.value) return;
          const stocks = JSON.parse(option.dataset.warehouseStocks || '{}');
          const quantity = Number(stocks[warehouseInput.value] || 0);
          option.textContent =
            `${option.dataset.name} (${option.dataset.sku}) · tồn ${quantity} ${option.dataset.unit}`;
        });
      });
    });
    depositAmountInput.addEventListener('input', updateSalesTotal);
    dateInput.addEventListener('change', () => {
      documentDateInput.value = dateInput.value;
      if (
        transactionForm.action.includes('/inventory/documents') &&
        editingDocumentType !== 'PURCHASE'
      ) {
        salesLines
          .querySelectorAll('.transaction-sales-line')
          .forEach((line) => {
            const priceInput = line.querySelector('.transaction-sale-price');
            const productSelect = line.querySelector('.transaction-sale-product');
            const option = productSelect.selectedOptions[0];

            if (option && option.value && priceInput.dataset.userEdited !== 'true') {
              priceInput.value = String(
                getEffectiveSalePrice(
                  {
                    salePrice: option.dataset.salePrice,
                    effectiveSalePrice: option.dataset.effectiveSalePrice,
                    effectiveSalePriceDate: option.dataset.effectiveSalePriceDate,
                    promotionType: option.dataset.promotionType,
                    promotionValue: option.dataset.promotionValue,
                    promotionStartDate: option.dataset.promotionStartDate,
                    promotionEndDate: option.dataset.promotionEndDate,
                  },
                  dateInput.value,
                ),
              );
              formatMoneyInput(priceInput);
            }
          });
        updateSalesTotal();
      }
    });
    document
      .getElementById('transaction-sales-add-line')
      .addEventListener('click', addTransactionSaleLine);
    transactionForm.addEventListener('submit', (event) => {
      if (transactionForm.action.includes('/inventory/documents')) {
        const selectedProducts = Array.from(
          salesLines.querySelectorAll('.transaction-sale-product'),
        ).map((select) => select.value);

        if (new Set(selectedProducts).size !== selectedProducts.length) {
          event.preventDefault();
          showToast('Một hàng hóa chỉ được chọn một lần trong cùng đơn bán.', 'error');
          return;
        }

        if (updateSalesTotal() < 1) {
          event.preventDefault();
          showToast('Tổng tiền đơn bán phải lớn hơn 0.', 'error');
          return;
        }

        if (
          paymentStatusInput.value === 'Đã đặt cọc' &&
          (getMoneyInputNumber(depositAmountInput) < 1 ||
            getMoneyInputNumber(depositAmountInput) >
              getMoneyInputNumber(amountInput))
        ) {
          event.preventDefault();
          showToast('Số tiền cọc phải lớn hơn 0 và không vượt quá tổng đơn hàng.', 'error');
        }
      }
    });

    document.querySelectorAll('[data-transaction-create]').forEach((button) => {
      button.addEventListener('click', () => {
        isEditing = false;
        editingDocumentType = '';
        transactionForm.reset();
        typeInput.value =
          button.dataset.defaultTransactionType === 'CHI' ? 'CHI' : 'THU';
        transactionForm.action = '/transactions';
        typeInput.name = 'type';
        typeInput.disabled = false;
        documentTypeInput.disabled = true;
        documentDateInput.disabled = true;
        categoryInput.name = 'category';
        categoryInput.disabled = false;
        dateInput.name = 'transactionDate';
        amountInput.name = 'amount';
        partyNameInput.value = '';
        salesLines.replaceChildren();
        dateInput.value = new Date().toISOString().slice(0, 10);
        updateTransactionType(categoriesByType[typeInput.value][0]);
        modalTitle.textContent = 'Thêm giao dịch';
      });
    });

    document.querySelectorAll('[data-transaction-edit]').forEach((button) => {
      button.addEventListener('click', () => {
        const transaction = JSON.parse(button.dataset.transactionEdit);
        const hasInventoryDocument = Boolean(
          transaction.inventoryDocumentId &&
            transaction.inventoryDocumentType,
        );

        isEditing = true;
        editingDocumentType = hasInventoryDocument
          ? transaction.inventoryDocumentType
          : '';
        transactionForm.action = hasInventoryDocument
          ? `/inventory/documents/${transaction.inventoryDocumentId}`
          : `/transactions/${transaction.id}`;
        salesLines.replaceChildren();
        typeInput.name = 'type';
        typeInput.disabled = false;
        documentTypeInput.disabled = true;
        documentDateInput.disabled = true;
        categoryInput.name = 'category';
        categoryInput.disabled = false;
        dateInput.name = 'transactionDate';
        amountInput.name = 'amount';
        partyNameInput.value = transaction.inventoryPartyName || '';
        if (transaction.inventoryWarehouseId) {
          warehouseInput.value = String(transaction.inventoryWarehouseId);
        }
        typeInput.value =
          editingDocumentType === 'PURCHASE'
            ? 'CHI'
            : editingDocumentType === 'SALE'
              ? 'THU'
              : transaction.type;
        updateTransactionType(transaction.category);
        amountInput.value = transaction.amount;
        formatMoneyInput(amountInput);
        dateInput.value = transaction.transactionDate;
        documentDateInput.value = transaction.transactionDate;
        paymentStatusInput.value = transaction.paymentStatus;
        depositAmountInput.value = transaction.inventoryDepositAmount || '';
        formatMoneyInput(depositAmountInput);
        updateSalesMode();
        warehouseInput.dispatchEvent(new Event('change'));
        customerInput.value =
          transaction.type === 'THU' ? transaction.customerId ?? '' : '';
        descriptionInput.value = transaction.description;
        if (hasInventoryDocument) {
          transaction.inventoryItems.forEach(addTransactionSaleLine);
          updateSalesTotal();
        }
        modalTitle.textContent = `Sửa phiếu #${transaction.id}`;
        submitLabel.textContent = hasInventoryDocument
          ? 'Lưu chứng từ'
          : 'Lưu thay đổi';
      });
    });
  }

  const transactionDetailsModal = document.getElementById(
    'transaction-details-modal',
  );

  if (transactionDetailsModal) {
    document.querySelectorAll('[data-transaction-view]').forEach((button) => {
      button.addEventListener('click', () => {
        const transaction = JSON.parse(button.dataset.transactionView);
        const approvalLabels = {
          APPROVED: 'Đã duyệt',
          PENDING: 'Chờ duyệt',
          REJECTED: 'Từ chối',
        };
        const typeLabel = transaction.type === 'THU' ? 'Thu' : 'Chi';
        const amountPrefix = transaction.type === 'THU' ? '+' : '−';

        document.getElementById('transaction-details-title').textContent =
          `Chi tiết phiếu #${transaction.id}`;
        document.getElementById('transaction-details-type').textContent =
          typeLabel;
        document.getElementById('transaction-details-amount').textContent =
          `${amountPrefix}${transaction.formattedAmount}`;
        document.getElementById('transaction-details-date').textContent =
          transaction.formattedDate;
        document.getElementById('transaction-details-category').textContent =
          transaction.category;
        document.getElementById('transaction-details-customer').textContent =
          transaction.customerName;
        document.getElementById('transaction-details-payment').textContent =
          transaction.paymentStatus;
        document.getElementById('transaction-details-approval').textContent =
          approvalLabels[transaction.approvalStatus];
        document.getElementById('transaction-details-creator').textContent =
          transaction.creatorName;
        document.getElementById('transaction-details-reviewer').textContent =
          transaction.reviewerName;
        document.getElementById('transaction-details-description').textContent =
          transaction.description || 'Không có diễn giải';

        const rejectionContainer = document.getElementById(
          'transaction-details-rejection-container',
        );
        rejectionContainer.classList.toggle(
          'hidden',
          !transaction.rejectionReason,
        );
        document.getElementById('transaction-details-rejection').textContent =
          transaction.rejectionReason;

        refreshIcons();
      });
    });
  }

  const userActionModal = document.getElementById('user-action-modal');

  if (userActionModal) {
    const userProfileForm = document.getElementById('user-profile-form');
    const userRoleForm = document.getElementById('user-role-form');
    const userStatusForm = document.getElementById('user-status-form');

    document.querySelectorAll('[data-user-open]').forEach((button) => {
      button.addEventListener('click', () => {
        const user = JSON.parse(button.dataset.userOpen);

        document.getElementById('user-action-title').textContent =
          user.fullName;
        document.getElementById('user-action-subtitle').textContent =
          `${user.username} · ${user.roleLabel}`;

        userProfileForm.action = `/users/${user.id}`;
        userProfileForm.elements.fullName.value = user.fullName;
        userProfileForm.elements.username.value = user.username;
        userProfileForm.elements.password.value = '';
        userProfileForm.elements.passwordConfirmation.value = '';

        userRoleForm.action = `/users/${user.id}/role`;
        userRoleForm.elements.role.value = user.role;
        userRoleForm.classList.toggle('hidden', user.role === 'admin');

        userStatusForm.action = `/users/${user.id}/status`;
        userStatusForm.classList.toggle('hidden', user.isSelf);
        document.getElementById('user-status-description').textContent =
          user.isActive
            ? 'Khóa tài khoản sẽ chặn đăng nhập và kết thúc các phiên hoạt động.'
            : 'Kích hoạt tài khoản để nhân viên có thể đăng nhập lại.';
        const statusButton = document.getElementById('user-status-button');
        statusButton.textContent = user.isActive
          ? 'Khóa tài khoản'
          : 'Kích hoạt tài khoản';
        statusButton.className = user.isActive
          ? 'rounded-lg border border-rose-200 px-4 py-2.5 text-sm font-semibold text-rose-700 hover:bg-rose-50'
          : 'rounded-lg border border-emerald-200 px-4 py-2.5 text-sm font-semibold text-emerald-700 hover:bg-emerald-50';

        refreshIcons();
      });
    });
  }

  const inventoryProductForm = document.getElementById(
    'inventory-product-form',
  );

  if (inventoryProductForm) {
    const productModalTitle = document.getElementById(
      'inventory-product-title',
    );
    const promotionTypeInput =
      inventoryProductForm.elements.promotionType;
    const promotionValueInput =
      inventoryProductForm.elements.promotionValue;
    const updatePromotionValueInput = () => {
      if (promotionTypeInput.value === 'fixed') {
        promotionValueInput.dataset.moneyInput = 'true';
        promotionValueInput.maxLength = 17;
        formatMoneyInput(promotionValueInput);
        return;
      }

      delete promotionValueInput.dataset.moneyInput;
      promotionValueInput.maxLength = 3;
      promotionValueInput.value = getMoneyDigits(promotionValueInput.value);
    };

    promotionTypeInput.addEventListener('change', updatePromotionValueInput);
    updatePromotionValueInput();

    document.querySelectorAll('[data-product-create]').forEach((button) => {
      button.addEventListener('click', () => {
        inventoryProductForm.reset();
        inventoryProductForm.action = '/inventory/products';
        const categorySelect = document.getElementById('inventory-category');
        const unitSelect = document.getElementById('inventory-unit');
        categorySelect.value = Array.from(categorySelect.options).some(
          (option) => option.value === 'Khác',
        )
          ? 'Khác'
          : categorySelect.options[0].value;
        unitSelect.value = Array.from(unitSelect.options).some(
          (option) => option.value === 'Cái',
        )
          ? 'Cái'
          : unitSelect.options[0].value;
        document.getElementById('inventory-cost-price').value = '0';
        document.getElementById('inventory-promotion-value').value = '0';
        formatMoneyInput(inventoryProductForm.elements.costPrice);
        formatMoneyInput(inventoryProductForm.elements.salePrice);
        updatePromotionValueInput();
        productModalTitle.textContent = 'Thêm hàng hóa';
      });
    });

    document.querySelectorAll('[data-product-edit]').forEach((button) => {
      button.addEventListener('click', () => {
        const product = JSON.parse(button.dataset.productEdit);

        inventoryProductForm.action = `/inventory/products/${product.id}`;
        inventoryProductForm.elements.name.value = product.name;
        inventoryProductForm.elements.category.value = product.category;
        inventoryProductForm.elements.unit.value = product.unit;
        inventoryProductForm.elements.costPrice.value = product.cost_price;
        inventoryProductForm.elements.salePrice.value = product.sale_price;
        inventoryProductForm.elements.promotionType.value =
          product.promotion_type || '';
        inventoryProductForm.elements.promotionValue.value =
          product.promotion_value;
        inventoryProductForm.elements.promotionStartDate.value =
          product.promotion_start_date || '';
        inventoryProductForm.elements.promotionEndDate.value =
          product.promotion_end_date || '';
        formatMoneyInput(inventoryProductForm.elements.costPrice);
        formatMoneyInput(inventoryProductForm.elements.salePrice);
        updatePromotionValueInput();
        productModalTitle.textContent = 'Chỉnh sửa hàng hóa';
      });
    });
  }

  const inventoryDocumentModal = document.getElementById(
    'inventory-document-modal',
  );

  if (inventoryDocumentModal) {
    const inventoryDocumentForm = document.getElementById(
      'inventory-document-form',
    );
    const documentTypeInput = document.getElementById(
      'inventory-document-type',
    );
    const documentTitle = document.getElementById(
      'inventory-document-title',
    );
    const documentDateInput = document.getElementById(
      'inventory-document-date',
    );
    const documentWarehouseInput = document.getElementById(
      'inventory-document-warehouse',
    );
    const supplierContainer = document.getElementById(
      'inventory-supplier-container',
    );
    const customerContainer = document.getElementById(
      'inventory-customer-container',
    );
    const documentHelp = document.getElementById('inventory-document-help');
    const paymentStatusInput = document.getElementById(
      'inventory-document-payment',
    );
    const depositContainer = document.getElementById(
      'inventory-deposit-container',
    );
    const depositAmountInput = document.getElementById(
      'inventory-deposit-amount',
    );
    const orderSummary = document.getElementById('inventory-order-summary');
    const orderTotal = document.getElementById('inventory-order-total');
    const orderRemaining = document.getElementById(
      'inventory-order-remaining',
    );
    const linesContainer = document.getElementById('inventory-lines');
    const lineTemplate = document.getElementById('inventory-line-template');
    const products = JSON.parse(inventoryDocumentModal.dataset.products);
    const autoApproveSales =
      inventoryDocumentModal.dataset.autoApproveSales === 'true';

    const getOptionProduct = (option) => ({
      costPrice: option.dataset.costPrice,
      salePrice: option.dataset.salePrice,
      effectiveSalePrice: option.dataset.effectiveSalePrice,
      effectiveSalePriceDate: option.dataset.effectiveSalePriceDate,
      promotionType: option.dataset.promotionType,
      promotionValue: option.dataset.promotionValue,
      promotionStartDate: option.dataset.promotionStartDate,
      promotionEndDate: option.dataset.promotionEndDate,
    });

    const updateInventoryProductOptionLabels = () => {
      Array.from(linesContainer.querySelectorAll('.inventory-product-select'))
        .forEach((select) => {
          Array.from(select.options).forEach((option) => {
            if (!option.value) {
              return;
            }

            const product = getOptionProduct(option);
            const warehouseStocks = JSON.parse(
              option.dataset.warehouseStocks || '{}',
            );
            const availableQuantity =
              warehouseStocks[documentWarehouseInput.value] || 0;
            option.textContent =
              `${option.dataset.name} (${option.dataset.sku}) · tồn ${availableQuantity} ${option.dataset.unit}` +
              ` · bán ${currencyFormatter.format(getEffectiveSalePrice(product, documentDateInput.value))}`;
          });
        });
    };

    const updateInventoryLinePrice = (line, force = false) => {
      const priceInput = line.querySelector('.inventory-unit-price');

      if (!force && priceInput.dataset.userEdited === 'true') {
        return;
      }

      const option = line.querySelector('.inventory-product-select')
        .selectedOptions[0];
      if (!option || !option.value) {
        setMoneyInputValue(priceInput, 0);
        priceInput.dataset.userEdited = 'false';
        return;
      }

      setMoneyInputValue(
        priceInput,
        documentTypeInput.value === 'PURCHASE'
          ? option.dataset.costPrice || '0'
          : getEffectiveSalePrice(
              getOptionProduct(option),
              documentDateInput.value,
            ),
      );
      priceInput.dataset.userEdited = 'false';
    };

    const addInventoryLine = () => {
      const line = lineTemplate.content.firstElementChild.cloneNode(true);
      const productSelect = line.querySelector('.inventory-product-select');
      const priceInput = line.querySelector('.inventory-unit-price');

      products.forEach((product) => {
        const option = document.createElement('option');
        option.value = product.id;
        option.dataset.name = product.name;
        option.dataset.sku = product.sku;
        option.dataset.stockQuantity = product.stockQuantity;
        option.dataset.warehouseStocks = JSON.stringify(product.warehouseStocks || {});
        option.dataset.unit = product.unit;
        option.dataset.costPrice = product.costPrice;
        option.dataset.salePrice = product.salePrice;
        option.dataset.effectiveSalePrice = product.effectiveSalePrice;
        option.dataset.effectiveSalePriceDate = product.effectiveSalePriceDate;
        option.dataset.promotionType = product.promotionType || '';
        option.dataset.promotionValue = product.promotionValue;
        option.dataset.promotionStartDate = product.promotionStartDate || '';
        option.dataset.promotionEndDate = product.promotionEndDate || '';
        productSelect.append(option);
      });

      line
        .querySelector('.inventory-remove-line')
        .addEventListener('click', () => {
          line.remove();
          updateInventoryOrderSummary();
        });
      productSelect.addEventListener('change', () => {
        updateInventoryLinePrice(line, true);
        updateInventoryOrderSummary();
      });
      priceInput.addEventListener('input', () => {
        priceInput.dataset.userEdited = 'true';
        updateInventoryOrderSummary();
      });
      line
        .querySelector('[name="quantity"]')
        .addEventListener('input', updateInventoryOrderSummary);
      linesContainer.append(line);
      refreshIcons();
      updateInventoryProductOptionLabels();
      updateInventoryDocumentType();
    };

    const updateInventoryDocumentType = () => {
      const isPurchase = documentTypeInput.value === 'PURCHASE';
      const depositOption = paymentStatusInput.querySelector(
        'option[value="Đã đặt cọc"]',
      );

      documentTitle.textContent = isPurchase
        ? 'Lập phiếu nhập kho'
        : 'Tạo đơn xuất / bán';
      supplierContainer.classList.toggle('hidden', !isPurchase);
      customerContainer.classList.toggle('hidden', isPurchase);
      documentHelp.textContent = isPurchase
        ? 'Tổng giá nhập sẽ tự tạo phiếu chi chờ Quản lý duyệt. Tồn kho và giá vốn bình quân chỉ cập nhật sau khi duyệt.'
        : autoApproveSales
          ? 'Giá bán hiện tại được điền sẵn. Đơn bán do Kế toán lập được tự động duyệt và trừ tồn ngay.'
          : 'Giá bán hiện tại (đã áp khuyến mại) được điền sẵn và có thể chỉnh sửa. Phiếu thu chờ Quản lý duyệt; tồn kho chỉ trừ sau khi duyệt.';
      depositOption.disabled = isPurchase;
      if (isPurchase && paymentStatusInput.value === 'Đã đặt cọc') {
        paymentStatusInput.value = 'Đã thanh toán';
      }
      const isDeposit = !isPurchase && paymentStatusInput.value === 'Đã đặt cọc';
      depositContainer.classList.toggle('hidden', !isDeposit);
      depositAmountInput.required = isDeposit;
      orderSummary.classList.toggle('hidden', isPurchase);

      linesContainer.querySelectorAll('.inventory-line').forEach((line) => {
        const priceLabel = line.querySelector('.inventory-unit-price-label');
        const priceInput = line.querySelector('.inventory-unit-price');

        priceLabel.textContent = isPurchase
          ? 'Giá nhập / đơn vị'
          : 'Giá bán / đơn vị';
        priceInput.required = true;
        priceInput.disabled = false;
        updateInventoryLinePrice(line);
      });
      updateInventoryOrderSummary();
    };

    const updateInventoryOrderSummary = () => {
      const total = Array.from(
        linesContainer.querySelectorAll('.inventory-line'),
      ).reduce((sum, line) => {
        const quantity = Number(line.querySelector('[name="quantity"]').value);
        const price = getMoneyInputNumber(
          line.querySelector('.inventory-unit-price'),
        );
        return sum + (Number.isFinite(quantity * price)
          ? Math.round(quantity * price)
          : 0);
      }, 0);
      const deposit = paymentStatusInput.value === 'Đã đặt cọc'
        ? getMoneyInputNumber(depositAmountInput)
        : 0;

      orderTotal.textContent = currencyFormatter.format(total);
      orderRemaining.textContent = currencyFormatter.format(
        Math.max(0, total - deposit),
      );
      return total;
    };

    document.querySelectorAll('[data-document-type]').forEach((button) => {
      button.addEventListener('click', () => {
        inventoryDocumentForm.reset();
        linesContainer.replaceChildren();
        documentTypeInput.value = button.dataset.documentType;
        documentDateInput.value = new Date().toISOString().slice(0, 10);
        addInventoryLine();
      });
    });

    document
      .getElementById('inventory-add-line')
      .addEventListener('click', addInventoryLine);
    paymentStatusInput.addEventListener('change', updateInventoryDocumentType);
    depositAmountInput.addEventListener('input', updateInventoryOrderSummary);
    documentWarehouseInput.addEventListener(
      'change',
      updateInventoryProductOptionLabels,
    );
    documentTypeInput.addEventListener('change', () => {
      linesContainer
        .querySelectorAll('.inventory-unit-price')
        .forEach((input) => {
          input.dataset.userEdited = 'false';
        });
      updateInventoryDocumentType();
    });
    documentDateInput.addEventListener('change', () => {
      updateInventoryProductOptionLabels();
      linesContainer
        .querySelectorAll('.inventory-line')
        .forEach((line) => updateInventoryLinePrice(line));
      updateInventoryOrderSummary();
    });
    inventoryDocumentForm.addEventListener('submit', (event) => {
      const selectedProducts = Array.from(
        linesContainer.querySelectorAll('.inventory-product-select'),
      ).map((select) => select.value);

      if (new Set(selectedProducts).size !== selectedProducts.length) {
        event.preventDefault();
        showToast('Một hàng hóa chỉ được chọn một lần trong cùng chứng từ.', 'error');
        return;
      }

      const total = updateInventoryOrderSummary();
      if (
        documentTypeInput.value === 'SALE' &&
        paymentStatusInput.value === 'Đã đặt cọc' &&
        (getMoneyInputNumber(depositAmountInput) < 1 ||
          getMoneyInputNumber(depositAmountInput) > total)
      ) {
        event.preventDefault();
        showToast('Số tiền cọc phải lớn hơn 0 và không vượt quá tổng đơn hàng.', 'error');
      }
    });
  }

  const detailModalElement = document.getElementById('customer-details-modal');

  if (detailModalElement) {
    const detailsName = document.getElementById('customer-details-name');
    const detailsContact = document.getElementById(
      'customer-details-contact',
    );
    const detailsContent = document.getElementById(
      'customer-details-content',
    );

    document.querySelectorAll('[data-customer-details]').forEach((button) => {
      button.addEventListener('click', async () => {
        detailsContent.textContent = 'Đang tải thông tin...';

        try {
          const response = await fetch(
            `/customers/${encodeURIComponent(button.dataset.customerDetails)}/details`,
            {
              headers: { Accept: 'application/json' },
              credentials: 'same-origin',
            },
          );
          const result = await response.json();

          if (!response.ok) {
            throw new Error(result.error || 'Không tải được thông tin khách hàng.');
          }

          detailsName.textContent = result.customer.name;
          detailsContact.textContent = [
            result.customer.phone,
            result.customer.email,
            result.customer.status,
          ]
            .filter(Boolean)
            .join(' · ');
          detailsContent.replaceChildren();

          const totals = document.createElement('div');
          totals.className = 'mb-6 grid gap-3 sm:grid-cols-2';
          totals.append(
            createSummaryCard('Tổng thu đã thanh toán', result.totals.paidIncome, 'text-emerald-700'),
            createSummaryCard('Công nợ tồn đọng', result.totals.outstanding, 'text-amber-700'),
          );
          detailsContent.append(totals);

          if (result.customer.notes) {
            const notes = document.createElement('p');
            notes.className = 'mb-5 rounded-lg bg-slate-50 p-3 text-sm text-slate-600';
            notes.textContent = `Ghi chú: ${result.customer.notes}`;
            detailsContent.append(notes);
          }

          const heading = document.createElement('h4');
          heading.className = 'mb-3 text-sm font-semibold text-slate-800';
          heading.textContent = 'Lịch sử giao dịch';
          detailsContent.append(heading);

          if (result.transactions.length === 0) {
            const emptyMessage = document.createElement('p');
            emptyMessage.className = 'py-6 text-center text-sm text-slate-500';
            emptyMessage.textContent = 'Khách hàng chưa có giao dịch nào.';
            detailsContent.append(emptyMessage);
          } else {
            const tableContainer = document.createElement('div');
            tableContainer.className = 'overflow-x-auto';
            const table = document.createElement('table');
            table.className = 'data-table min-w-[600px]';
            const tableHead = document.createElement('thead');
            const headRow = document.createElement('tr');

            for (const label of [
              'Ngày',
              'Loại',
              'Diễn giải',
              'Số tiền',
              'Thanh toán',
              'Duyệt',
            ]) {
              const cell = document.createElement('th');
              cell.textContent = label;
              headRow.append(cell);
            }

            tableHead.append(headRow);
            const tableBody = document.createElement('tbody');

            for (const transaction of result.transactions) {
              const row = document.createElement('tr');
              const values = [
                transaction.formattedDate,
                transaction.type === 'THU' ? 'Thu' : 'Chi',
                transaction.description || transaction.category,
                transaction.formattedAmount,
                transaction.payment_status,
                transaction.approval_status === 'PENDING'
                  ? 'Chờ duyệt'
                  : transaction.approval_status === 'REJECTED'
                    ? `Từ chối: ${transaction.rejection_reason}`
                    : 'Đã duyệt',
              ];

              for (const value of values) {
                const cell = document.createElement('td');
                cell.textContent = value;
                row.append(cell);
              }

              tableBody.append(row);
            }

            table.append(tableHead, tableBody);
            tableContainer.append(table);
            detailsContent.append(tableContainer);
          }

          refreshIcons();
        } catch (error) {
          detailsContent.textContent = error.message;
          showToast(error.message, 'error');
        }
      });
    });
  }

  const chartCanvas = document.getElementById('monthly-chart');

  if (chartCanvas && window.Chart) {
    const labels = JSON.parse(chartCanvas.dataset.labels);
    const income = JSON.parse(chartCanvas.dataset.income);
    const expenses = JSON.parse(chartCanvas.dataset.expenses);
    const datasets = [
      {
        label: 'Tổng thu',
        data: income,
        backgroundColor: '#10b981',
        borderRadius: 7,
        borderSkipped: false,
        maxBarThickness: 30,
      },
    ];

    if (chartCanvas.dataset.canViewCosts === 'true') {
      datasets.push({
        label: 'Tổng chi',
        data: expenses,
        backgroundColor: '#fb7185',
        borderRadius: 7,
        borderSkipped: false,
        maxBarThickness: 30,
      });
    }

    new window.Chart(chartCanvas, {
      type: 'bar',
      data: {
        labels,
        datasets,
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { intersect: false, mode: 'index' },
        plugins: {
          legend: {
            position: 'bottom',
            labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 8, padding: 20 },
          },
          tooltip: {
            callbacks: {
              label: (context) => `${context.dataset.label}: ${currencyFormatter.format(context.parsed.y)}`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: { color: '#64748b', font: { family: 'Inter' } },
          },
          y: {
            beginAtZero: true,
            border: { display: false, dash: [4, 4] },
            grid: { color: '#f1f5f9' },
            ticks: {
              color: '#94a3b8',
              font: { family: 'Inter', size: 11 },
              callback: (value) => {
                const amount = Number(value);

                if (amount >= 1_000_000) {
                  return `${(amount / 1_000_000).toLocaleString('vi-VN')} tr`;
                }

                if (amount >= 1_000) {
                  return `${(amount / 1_000).toLocaleString('vi-VN')} nghìn`;
                }

                return amount.toLocaleString('vi-VN');
              },
            },
          },
        },
      },
    });
  }

  function createSummaryCard(label, value, valueClass) {
    const card = document.createElement('div');
    card.className = 'rounded-xl border border-slate-200 bg-white p-4';
    const title = document.createElement('p');
    title.className = 'text-xs font-medium text-slate-500';
    title.textContent = label;
    const amount = document.createElement('p');
    amount.className = `mt-2 text-lg font-bold ${valueClass}`;
    amount.textContent = value;
    card.append(title, amount);

    return card;
  }

  document.addEventListener('submit', (event) => {
    const form = event.target;
    form.querySelectorAll('[data-money-input]').forEach((input) => {
      input.value = getMoneyDigits(input.value);
    });
  });

  refreshIcons();
})();
