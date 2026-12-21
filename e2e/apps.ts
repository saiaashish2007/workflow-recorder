import { createServer, type IncomingMessage, type Server } from 'node:http';

export interface Order { id: string; customer: string; email: string; amount: string }
export const ORDERS: Order[] = [
  { id: 'SO-7001', customer: 'Bluebird Bakery', email: 'accounts@bluebird.test', amount: '1,284.50' },
  { id: 'SO-7002', customer: 'Harlan & Sons Plumbing', email: 'pay@harlan.test', amount: '310.00' },
  { id: 'SO-7003', customer: 'Quill Stationery', email: 'ap@quill.test', amount: '92.75' },
  { id: 'SO-7004', customer: 'Tamarind Catering', email: 'books@tamarind.test', amount: '4,410.20' },
  { id: 'SO-7005', customer: 'Osprey Marine', email: 'office@osprey.test', amount: '77.00' },
  { id: 'SO-7006', customer: 'Juniper Dental', email: 'billing@juniper.test', amount: '655.10' },
];
export const invoices: Record<string, string>[] = [];
export const tickets = [
  { id: 'T-11', who: 'Ana Ruiz', status: 'Open', note: '' }, { id: 'T-12', who: 'Ben Cole', status: 'Open', note: '' },
  { id: 'T-13', who: 'Cy Park', status: 'Open', note: '' }, { id: 'T-14', who: 'Dee Shah', status: 'Open', note: '' },
  { id: 'T-15', who: 'Eli West', status: 'Open', note: '' },
];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title: string, body: string) => `<!doctype html><meta charset=utf-8><title>${title}</title><link rel=icon href="data:,"><style>body{font:16px system-ui;margin:32px;max-width:760px}td,th{padding:8px 14px;text-align:left}label{display:block;margin:12px 0}input,select{font:inherit;padding:6px}dialog{width:420px}[contenteditable]{border:1px solid #888;min-height:50px}</style><h1>${title}</h1>${body}`;
const body = async (r: IncomingMessage) => { let s = ''; for await (const c of r) s += c; return s; };
function listen(handler: (url: URL, req: IncomingMessage) => Promise<{ html?: string; to?: string; json?: unknown }>): Promise<{ url: string; server: Server }> {
  const server = createServer(async (req, res) => {
    const r = await handler(new URL(req.url!, 'http://x'), req);
    if (r.to) res.writeHead(303, { location: r.to }).end();
    else if (r.json) res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(r.json));
    else res.writeHead(r.html ? 200 : 404, { 'content-type': 'text/html' }).end(r.html ?? 'Not found');
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` })));
}

/** An order system: a table of orders and a page for each. */
export const ordersApp = () => listen(async (u) => {
  if (u.pathname === '/orders') return { html: page('Orders', `<table><thead><tr><th>Order</th><th>Customer</th></tr></thead><tbody>${ORDERS.map((o) => `<tr><td><a href="/orders/${o.id}">${o.id}</a></td><td>${esc(o.customer)}</td></tr>`).join('')}</tbody></table>`) };
  const o = ORDERS.find((x) => u.pathname === `/orders/${x.id}`);
  return o ? { html: page('Order', `<p><a href="/orders">All orders</a></p><table><tr><th>Customer</th><td id="customer">${esc(o.customer)}</td></tr><tr><th>Email</th><td id="email">${o.email}</td></tr><tr><th>Total</th><td id="total">${o.amount}</td></tr></table>`) } : {};
});

/** A separate billing system with an ordinary server-side form. */
export const billingApp = () => listen(async (u, req) => {
  if (u.pathname === '/invoices/new' && req.method === 'POST') {
    invoices.push(Object.fromEntries(new URLSearchParams(await body(req))));
    return { to: `/invoices/${9000 + invoices.length}/saved` };
  }
  if (u.pathname === '/invoices/new') return { html: page('New invoice', `<form method=post>
    <label>Customer <input name=customer required></label><label>Billing email <input name=email type=email></label>
    <label>Amount <input name=amount required></label><label>Order reference <input name=reference></label>
    <label>Terms <select name=terms><option value="">Choose</option><option value=30>Net 30</option><option value=60>Net 60</option></select></label>
    <label><input type=checkbox name=notify value=yes> Email the customer</label>
    <button>Save invoice</button></form>`) };
  if (/^\/invoices\/\d+\/saved$/.test(u.pathname)) return { html: page('Invoice saved', '<a href="/invoices/new">New invoice</a>') };
  return {};
});

/** A single-page app: repeated row buttons, a dialog, rich text, fetch, an iframe and a new tab. */
export const deskApp = () => listen(async (u, req) => {
  if (u.pathname === '/api/save') {
    const b = JSON.parse(await body(req));
    Object.assign(tickets.find((t) => t.id === b.id)!, { status: b.status, note: b.note, minutes: b.minutes });
    return { json: { ok: true } };
  }
  if (u.pathname === '/guide') return { html: page('Reply guide', '<button onclick="this.textContent=\'Read\'">Mark as read</button>') };
  if (u.pathname === '/timer') return { html: page('Timer', '<label>Minutes spent <input id=mins oninput="parent.postMessage(this.value,\'*\')"></label>') };
  if (u.pathname !== '/desk') return {};
  const q = (u.searchParams.get('q') ?? '').toLowerCase();
  return { html: page('Help desk', `<form role=search><input type=search name=q placeholder="Find tickets"></form>
    <p><a href="/guide" target=_blank rel=opener>Reply guide</a></p>
    <table><thead><tr><th>Ticket</th><th>Person</th><th>Status</th><th></th></tr></thead><tbody>${tickets.filter((t) => t.status.toLowerCase().includes(q)).map((t) => `<tr><td>${t.id}</td><td>${t.who}</td><td class=st>${t.status}</td><td><button onclick="edit('${t.id}',this)">Edit</button></td></tr>`).join('')}</tbody></table>
    <dialog id=d><h2>Edit ticket</h2><fieldset><legend>New status</legend><label><input type=radio name=s value=Closed> Closed</label><label><input type=radio name=s value=Waiting> Waiting</label></fieldset>
    <p id=nl>Reply</p><div contenteditable role=textbox aria-labelledby=nl id=note></div><iframe src="/timer" style="width:100%;height:160px"></iframe><button onclick="save()">Update ticket</button></dialog>
    <script>let id,row,mins='';onmessage=e=>mins=e.data;function edit(i,b){id=i;row=b.closest('tr');note.innerText='';d.querySelectorAll('[name=s]').forEach(x=>x.checked=false);d.showModal()}
    async function save(){const status=d.querySelector('[name=s]:checked').value;await fetch('/api/save',{method:'POST',body:JSON.stringify({id,status,note:note.innerText,minutes:mins})});row.querySelector('.st').textContent=status;d.close()}</script>`) };
});
