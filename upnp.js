// Tiny UPnP port opener (no dependencies): asks your router to forward a TCP port to this machine,
// renews the forward every 50 minutes, and removes it when Sourcetify stops.
const dgram = require('dgram');

const SSDP_ADDR = '239.255.255.250';
const SERVICE_RE = /urn:schemas-upnp-org:service:WAN(IP|PPP)Connection:\d/;
let mapping = null; // { control, service, port, renew }

function discover(timeout = 4000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const done = (err, val) => { clearTimeout(timer); try { sock.close(); } catch {} err ? reject(err) : resolve(val); };
    const timer = setTimeout(() => done(new Error('no UPnP router answered')), timeout);
    sock.on('message', (msg, rinfo) => {
      const loc = /^location:\s*(\S+)/im.exec(msg.toString());
      if (loc) done(null, { location: loc[1], gateway: rinfo.address });
    });
    sock.on('error', (e) => done(e));
    sock.bind(() => {
      for (const st of ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'urn:schemas-upnp-org:device:InternetGatewayDevice:2', 'urn:schemas-upnp-org:service:WANIPConnection:1']) {
        const m = `M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDR}:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`;
        sock.send(m, 1900, SSDP_ADDR);
      }
    });
  });
}

async function findControl(location) {
  const xml = await (await fetch(location, { signal: AbortSignal.timeout(5000) })).text();
  const base = (/<URLBase>\s*([^<]+?)\s*<\/URLBase>/i.exec(xml) || [])[1] || location;
  for (const block of xml.split(/<service>/i).slice(1)) {
    const type = (/<serviceType>\s*([^<]+?)\s*<\/serviceType>/i.exec(block) || [])[1];
    const ctrl = (/<controlURL>\s*([^<]+?)\s*<\/controlURL>/i.exec(block) || [])[1];
    if (type && ctrl && SERVICE_RE.test(type)) return { service: type, control: new URL(ctrl, base).toString() };
  }
  throw new Error('router has no port-forwarding service');
}

async function soap(control, service, action, args = {}) {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${service}">` +
    Object.entries(args).map(([k, v]) => `<${k}>${String(v).replace(/[<&>]/g, '')}</${k}>`).join('') +
    `</u:${action}></s:Body></s:Envelope>`;
  const r = await fetch(control, {
    method: 'POST', body, signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${service}#${action}"` },
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`router refused ${action} (${(/<errorDescription>([^<]*)/.exec(text) || [])[1] || r.status})`);
  return text;
}

// this machine's address on the router's network
function localAddressFor(gateway) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    s.connect(1900, gateway, () => { const a = s.address().address; s.close(); resolve(a); });
    s.on('error', reject);
  });
}

async function addMapping(m, lease) {
  return soap(m.control, m.service, 'AddPortMapping', {
    NewRemoteHost: '', NewExternalPort: m.port, NewProtocol: 'TCP', NewInternalPort: m.port,
    NewInternalClient: m.client, NewEnabled: 1, NewPortMappingDescription: m.name, NewLeaseDuration: lease,
  });
}

async function open(port, name = 'Sourcetify') {
  const { location, gateway } = await discover();
  const { control, service } = await findControl(location);
  const client = await localAddressFor(gateway);
  const m = { control, service, port, client, name };
  try { await addMapping(m, 3600); } catch { await addMapping(m, 0); } // some routers only accept permanent forwards
  const ipXml = await soap(control, service, 'GetExternalIPAddress').catch(() => '');
  const externalIp = (/<NewExternalIPAddress>([^<]*)</.exec(ipXml) || [])[1] || null;
  m.renew = setInterval(() => addMapping(m, 3600).catch(() => {}), 50 * 60e3);
  m.renew.unref();
  mapping = m;
  return { externalIp, internal: client };
}

async function close() {
  if (!mapping) return;
  clearInterval(mapping.renew);
  await soap(mapping.control, mapping.service, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: mapping.port, NewProtocol: 'TCP' }).catch(() => {});
  mapping = null;
}

module.exports = { open, close };
