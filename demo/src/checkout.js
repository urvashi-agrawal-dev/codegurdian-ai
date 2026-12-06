// Checkout helpers. (Before the fix, files named "checkout" were skipped because the path contains "out".)

export function applyDiscount(total, discountExpression) {
  const discount = eval(discountExpression);
  return total - discount;
}

export function showReceipt(element, customerName) {
  element.innerHTML = '<h2>Thank you, ' + customerName + '</h2>';
}
