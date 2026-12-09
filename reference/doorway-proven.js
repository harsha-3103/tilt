// Tilt doorway test: hooks wallet signing on the page, decodes Jupiter Perps
// instructions, logs them, then passes the call through UNCHANGED.
(() => {
  if (window.__tiltDoorway) return;
  window.__tiltDoorway = true;

  const IDL = __IDL__;
  const PERPS = 'PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu';
  const TAG = '%c[Tilt]';
  const STYLE = 'background:#111;color:#7CFC00;padding:2px 6px;border-radius:3px';
  const log = (...a) => console.log(TAG, STYLE, ...a);

  // ---------- base58 ----------
  const ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function b58(bytes) {
    let n = 0n;
    for (const b of bytes) n = n * 256n + BigInt(b);
    let s = '';
    while (n > 0n) { s = ALPH[Number(n % 58n)] + s; n /= 58n; }
    for (const b of bytes) { if (b === 0) s = '1' + s; else break; }
    return s;
  }
  const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');

  // ---------- message parsing ----------
  function cu16(buf, o) {
    let v = 0, shift = 0, len = 0;
    while (true) {
      const b = buf[o + len]; len++;
      v |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
    }
    return [v, len];
  }
  function parseFullTx(bytes) { // signatures + message
    const [n, l] = cu16(bytes, 0);
    return bytes.slice(l + 64 * n);
  }
  function parseMessage(m) {
    let o = 0;
    let version = 'legacy';
    if (m[0] & 0x80) { version = m[0] & 0x7f; o = 1; }
    o += 3; // header
    const [nKeys, l1] = cu16(m, o); o += l1;
    const keys = [];
    for (let i = 0; i < nKeys; i++) { keys.push(b58(m.slice(o, o + 32))); o += 32; }
    o += 32; // blockhash
    const [nIx, l2] = cu16(m, o); o += l2;
    const ixs = [];
    for (let i = 0; i < nIx; i++) {
      const pid = m[o]; o += 1;
      const [na, l3] = cu16(m, o); o += l3;
      const accts = Array.from(m.slice(o, o + na)); o += na;
      const [nd, l4] = cu16(m, o); o += l4;
      const data = m.slice(o, o + nd); o += nd;
      ixs.push({ program: keys[pid] || `lookup#${pid}`, accts, data });
    }
    return { version, keys, ixs };
  }

  // ---------- borsh decoding from IDL ----------
  const TYPES = Object.fromEntries(IDL.types.map((t) => [t.name, t.type]));
  function dec(type, buf, st) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const rdU = (bytes) => { let v = 0n; for (let i = bytes - 1; i >= 0; i--) v = (v << 8n) | BigInt(buf[st.o + i]); st.o += bytes; return v; };
    if (typeof type === 'string') {
      switch (type) {
        case 'u8': return buf[st.o++];
        case 'bool': return buf[st.o++] !== 0;
        case 'u16': { const v = dv.getUint16(st.o, true); st.o += 2; return v; }
        case 'u32': { const v = dv.getUint32(st.o, true); st.o += 4; return v; }
        case 'i32': { const v = dv.getInt32(st.o, true); st.o += 4; return v; }
        case 'u64': return rdU(8).toString();
        case 'i64': return BigInt.asIntN(64, rdU(8)).toString();
        case 'u128': return rdU(16).toString();
        case 'i128': return BigInt.asIntN(128, rdU(16)).toString();
        case 'publicKey': { const k = b58(buf.slice(st.o, st.o + 32)); st.o += 32; return k; }
        case 'string': { const n = dv.getUint32(st.o, true); st.o += 4; const s = new TextDecoder().decode(buf.slice(st.o, st.o + n)); st.o += n; return s; }
        case 'bytes': { const n = dv.getUint32(st.o, true); st.o += 4; const s = hex(buf.slice(st.o, st.o + n)); st.o += n; return s; }
        default: throw new Error('unknown type ' + type);
      }
    }
    if (type.option !== undefined) return buf[st.o++] ? dec(type.option, buf, st) : null;
    if (type.vec !== undefined) { const n = dv.getUint32(st.o, true); st.o += 4; return Array.from({ length: n }, () => dec(type.vec, buf, st)); }
    if (type.array !== undefined) return Array.from({ length: type.array[1] }, () => dec(type.array[0], buf, st));
    if (type.defined !== undefined) {
      const t = TYPES[type.defined];
      if (!t) throw new Error('unknown defined ' + type.defined);
      if (t.kind === 'struct') { const r = {}; for (const f of t.fields) r[f.name] = dec(f.type, buf, st); return r; }
      if (t.kind === 'enum') {
        const v = t.variants[buf[st.o++]];
        if (!v.fields) return v.name;
        const r = {};
        v.fields.forEach((f, i) => { r[f.name || i] = dec(f.type || f, buf, st); });
        return { [v.name]: r };
      }
    }
    throw new Error('cannot decode ' + JSON.stringify(type));
  }
  const BY_DISC = Object.fromEntries(IDL.instructions.map((i) => [i.disc, i]));
  BY_DISC['7a822112d32ca13a'] = { name: 'closePositionRequest3', args: [] };
  BY_DISC['a2bfc83e8b3eb011'] = { name: 'instantDecreasePosition2', args: [] };
  function decodePerps(data) {
    const d = hex(data.slice(0, 8));
    const ix = BY_DISC[d];
    if (!ix) return { name: `unknown(disc ${d})` };
    const st = { o: 8 };
    const args = {};
    try { for (const a of ix.args) args[a.name] = dec(a.type, data, st); }
    catch (e) { return { name: ix.name, error: String(e) }; }
    return { name: ix.name, args };
  }

  // ---------- get message bytes from whatever the dApp passes ----------
  function messageBytes(tx) {
    if (tx instanceof Uint8Array) return parseFullTx(tx);
    if (tx && tx.message && typeof tx.message.serialize === 'function' && 'version' in tx) return tx.message.serialize();
    if (tx && typeof tx.serializeMessage === 'function') return tx.serializeMessage();
    if (tx && typeof tx.serialize === 'function') return parseFullTx(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
    throw new Error('unrecognised transaction object');
  }

  // human-readable: Jupiter Perps uses 6-decimal USD values
  function readable(a) {
    if (!a) return a;
    const p = a.params || a; const r = {};
    for (const [k, v] of Object.entries(p)) {
      if (/Usd|Price|priceSlippage/i.test(k) && typeof v === 'string') r[k] = '$' + (Number(v) / 1e6).toFixed(4);
      else if (k === 'requestTime') r[k] = new Date(Number(v) * 1000).toISOString();
      else r[k] = v;
    }
    return r;
  }
  let count = 0;
  function inspect(via, txs) {
    for (const tx of txs) {
      count++;
      try {
        const msg = parseMessage(new Uint8Array(messageBytes(tx)));
        const programs = [...new Set(msg.ixs.map((i) => i.program))];
        const perps = msg.ixs.filter((i) => i.program === PERPS).map((i) => decodePerps(i.data));
        log(`#${count} sign request via ${via} | tx version: ${msg.version} | programs:`, programs);
        if (perps.length) {
          perps.forEach((p) => log('JUPITER PERPS ->', p.name, JSON.stringify(readable(p.args)) || p.error || ''));
          lastLabel = perps.map((p) => p.name).join(', ');
        } else {
          lastLabel = '';
        }
      } catch (e) {
        log(`#${count} sign request via ${via} — could not decode:`, e);
        toast(`Caught a sign request via ${via} (decode failed, see console)`);
      }
    }
  }

  function toast(text) {
    try {
      const host = document.createElement('div');
      const sh = host.attachShadow({ mode: 'closed' });
      sh.innerHTML = `<div style="position:fixed;bottom:20px;right:20px;z-index:2147483647;background:#111;color:#7CFC00;font:13px/1.4 system-ui;padding:10px 14px;border-radius:8px;box-shadow:0 4px 20px #0008;max-width:360px">Tilt doorway ✓ ${text}</div>`;
      (document.body || document.documentElement).appendChild(host);
      setTimeout(() => host.remove(), 6000);
    } catch (_) {}
  }

  // ---------- v0.3 gate: hold the sign call until the tester chooses ----------
  function gate(label) {
    return new Promise((resolve, reject) => {
      const host = document.createElement('div');
      const sh = host.attachShadow({ mode: 'closed' });
      const t0 = Date.now();
      sh.innerHTML = `<div style="position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:#0006;font:14px/1.5 system-ui">
        <div style="background:#111;color:#eee;padding:20px 22px;border-radius:12px;width:360px;box-shadow:0 8px 40px #000a">
          <div style="color:#7CFC00;font-weight:600;margin-bottom:6px">Tilt hold test</div>
          <div style="margin-bottom:10px">Caught: <b>${label}</b><br>Held for <b id="t">0</b> s. Phantom has not opened yet.</div>
          <div style="display:flex;gap:8px">
            <button id="go" style="flex:1;padding:8px;border-radius:8px;border:0;background:#7CFC00;color:#000;font-weight:600;cursor:pointer">Release to Phantom</button>
            <button id="no" style="flex:1;padding:8px;border-radius:8px;border:1px solid #555;background:#222;color:#eee;cursor:pointer">Reject (Tilt blocks)</button>
          </div></div></div>`;
      (document.body || document.documentElement).appendChild(host);
      const iv = setInterval(() => { sh.getElementById('t').textContent = Math.round((Date.now() - t0) / 1000); }, 250);
      const done = () => { clearInterval(iv); host.remove(); };
      sh.getElementById('go').onclick = () => { const s = Math.round((Date.now() - t0) / 1000); log(`RELEASED after ${s} s`); done(); resolve(); };
      sh.getElementById('no').onclick = () => { const s = Math.round((Date.now() - t0) / 1000); log(`REJECTED by Tilt after ${s} s`); done();
        const e = new Error('User rejected the request.'); e.code = 4001; reject(e); };
    });
  }
  let lastLabel = '';

  // ---------- hook 1: legacy injected providers ----------
  function wrapLegacy(p, name) {
    if (!p || p.__tiltWrapped) return;
    try {
      for (const m of ['signTransaction', 'signAllTransactions', 'signAndSendTransaction', 'signAndSendAllTransactions']) {
        const orig = p[m];
        if (typeof orig !== 'function') continue;
        p[m] = async function (arg, ...rest) {
          lastLabel = '';
          inspect(`${name}.${m}`, Array.isArray(arg) ? arg : [arg]);
          if (lastLabel) await gate(lastLabel);
          return orig.call(this, arg, ...rest);
        };
      }
      p.__tiltWrapped = true;
      log(`hooked legacy provider: ${name}`);
    } catch (e) { log(`could not hook ${name}:`, e); }
  }
  const legacyTargets = () => [
    [window.phantom && window.phantom.solana, 'phantom.solana'],
    [window.solana, 'window.solana'],
    [window.solflare, 'solflare'],
    [window.backpack, 'backpack'],
    [window.glowSolana, 'glow'],
  ];
  let tries = 0;
  const poll = setInterval(() => {
    legacyTargets().forEach(([p, n]) => wrapLegacy(p, n));
    if (++tries > 100) clearInterval(poll); // ~20s
  }, 200);

  // ---------- hook 2: Wallet Standard ----------
  const wrapped = new WeakMap();
  function wrapFeatures(features, wname) {
    const out = { ...features };
    const st = features['solana:signTransaction'];
    if (st) out['solana:signTransaction'] = { ...st, signTransaction: async (...inputs) => { lastLabel = ''; inspect(`${wname} (wallet-standard) signTransaction`, inputs.map((i) => i.transaction)); if (lastLabel) await gate(lastLabel); return st.signTransaction(...inputs); } };
    const ss = features['solana:signAndSendTransaction'];
    if (ss) out['solana:signAndSendTransaction'] = { ...ss, signAndSendTransaction: async (...inputs) => { lastLabel = ''; inspect(`${wname} (wallet-standard) signAndSendTransaction`, inputs.map((i) => i.transaction)); if (lastLabel) await gate(lastLabel); return ss.signAndSendTransaction(...inputs); } };
    return out;
  }
  function proxyWallet(w) {
    if (wrapped.has(w)) return wrapped.get(w);
    const px = new Proxy(w, {
      get(t, prop) {
        const v = Reflect.get(t, prop, t);
        if (prop === 'features') return wrapFeatures(v, t.name);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    wrapped.set(w, px);
    log(`hooked wallet-standard wallet: ${w.name}`);
    return px;
  }
  // NOTE: wallet-standard's RegisterWalletEvent forbids stopImmediatePropagation (v0.1 crashed here).
  // Wallets that register late are still caught through their injected provider hook above.
  // Apps announce readiness with this event; wallets call register() on it.
  // (the app's api object is usually frozen, so re-dispatch a wrapped copy instead)
  window.addEventListener('wallet-standard:app-ready', (ev) => {
    if (ev.__tilt) return;
    const api = ev.detail;
    if (!api || typeof api.register !== 'function') return;
    try { ev.stopImmediatePropagation(); } catch (_) { return; } // some wallet libraries forbid this; then skip safely
    const ne = new CustomEvent('wallet-standard:app-ready', {
      detail: Object.freeze({ register: (...ws) => api.register(...ws.map(proxyWallet)) }),
    });
    ne.__tilt = true;
    window.dispatchEvent(ne);
  }, true);

  log('doorway test loaded on', location.hostname, '— waiting for wallet sign requests');
})();
