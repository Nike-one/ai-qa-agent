// Builds the orders table at runtime: 250 rows x 9 cells, plus some sorting/formatting work.
(function () {
  const statuses = ['pending', 'paid', 'shipped', 'delivered', 'refunded'];
  let seed = 42;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const orders = [];
  for (let i = 0; i < 250; i++) {
    orders.push({
      id: 100000 + i,
      customer: 'Customer ' + Math.floor(rand() * 5000),
      email: 'user' + i + '@example.test',
      items: 1 + Math.floor(rand() * 9),
      total: Math.round(rand() * 100000) / 100,
      status: statuses[Math.floor(rand() * statuses.length)],
      created: new Date(1700000000000 + Math.floor(rand() * 3e10)),
    });
  }
  orders.sort((a, b) => b.total - a.total || a.id - b.id);
  const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

  const table = document.createElement('table');
  table.id = 'orders';
  // Not table.createTHead(): Obscura 0.2.7 doesn't implement it (createTBody works). See RESULTS.md.
  const head = table.appendChild(document.createElement('thead')).insertRow();
  for (const label of ['#', 'Order', 'Customer', 'Email', 'Items', 'Total', 'Status', 'Created', 'Action']) {
    const th = document.createElement('th');
    th.textContent = label;
    head.appendChild(th);
  }
  const body = table.createTBody();
  orders.forEach((o, idx) => {
    const tr = body.insertRow();
    const cells = [idx + 1, o.id, o.customer, o.email, o.items, fmt.format(o.total), o.status, o.created.toISOString().slice(0, 10)];
    for (const value of cells) tr.insertCell().textContent = String(value);
    const action = tr.insertCell();
    const btn = document.createElement('button');
    btn.textContent = 'View';
    btn.dataset.id = String(o.id);
    action.appendChild(btn);
  });
  document.getElementById('dynamic').appendChild(table);
  document.getElementById('order-count').textContent = String(orders.length);
})();
