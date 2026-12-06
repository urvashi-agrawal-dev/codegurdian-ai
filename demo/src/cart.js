// Shopping cart helpers with deliberate bugs for the CodeGuardian demo.

export function cartTotal(items) {
  let total = 0;
  for (const product of items) {
    total += item.price * product.quantity;
  }
  return total;
}

export function findProduct(items, id) {
  var match = items.find(product => product.id == id);
  if (match == null) {
    console.log('Product not found: ' + id);
  }
  return match;
}
