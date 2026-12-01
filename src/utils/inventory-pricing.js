const getEffectiveSalePrice = (product, date) => {
  const isPromotionActive =
    product.promotion_type &&
    (!product.promotion_start_date || date >= product.promotion_start_date) &&
    (!product.promotion_end_date || date <= product.promotion_end_date);

  if (!isPromotionActive) {
    return { discount: 0, price: product.sale_price };
  }

  const discount =
    product.promotion_type === 'percent'
      ? Math.round((product.sale_price * product.promotion_value) / 100)
      : Math.min(product.sale_price, product.promotion_value);

  return {
    discount,
    price: product.sale_price - discount,
  };
};

module.exports = { getEffectiveSalePrice };
