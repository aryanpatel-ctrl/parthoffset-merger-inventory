/* Supplier purchase return page. Plain JavaScript; values are inserted as text only. */
(function () {
  'use strict';

  var token = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');
  var API = '/vendor-return/api/' + encodeURIComponent(token);
  var data = null;
  var busy = false;

  function $(id) { return document.getElementById(id); }
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v === true ? '' : v);
    });
    (children || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function money(v) { return '₹' + (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function num(v) { return (Number(v) || 0).toLocaleString('en-IN'); }
  var istDay = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
  var istFull = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
  function day(v) { return v ? istDay.format(new Date(v)) : '-'; }
  function when(v) { return v ? istFull.format(new Date(v)) + ' IST' : ''; }
  function isoDate(d) {
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }

  function request(method, path, body) {
    var opts = { method: method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    if (body) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
    return fetch(API + path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) {
        if (!res.ok || json.status === false) {
          var err = new Error(json.message || (res.status === 429 ? 'Too many requests. Please wait a few minutes.' : 'Something went wrong. Please try again.'));
          err.statusCode = res.status;
          throw err;
        }
        return json;
      });
    }, function () { throw new Error('Could not reach the server. Check your internet connection and try again.'); });
  }

  function showError(message) {
    var box = $('errorBox');
    box.textContent = message;
    box.hidden = false;
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function hideError() { $('errorBox').hidden = true; }
  function banner(kind, text) {
    var b = $('stateBanner');
    if (!text) { b.hidden = true; return; }
    b.className = 'banner' + (kind ? ' ' + kind : '');
    $('stateText').textContent = text;
    b.hidden = false;
  }

  function load() {
    return request('GET', '').then(function (json) {
      data = json.data;
      $('loading').hidden = true;
      $('content').hidden = false;
      render();
    }).catch(function (err) {
      $('loading').hidden = true;
      $('fatal').hidden = false;
      $('fatalMessage').textContent = err.message;
    });
  }

  function totalQty(items) {
    var units = {};
    items.forEach(function (i) { units[i.unit] = (units[i.unit] || 0) + (Number(i.returnQty) || 0); });
    return Object.keys(units).map(function (u) { return num(units[u]) + ' ' + u; }).join(', ');
  }

  function outcomeRows(rows) {
    var box = el('div', { className: 'outcome' });
    rows.forEach(function (r) { if (r) box.appendChild(el('div', { className: 'row' }, [el('span', { text: r[0] }), el('b', { text: r[1] })])); });
    return box;
  }

  function render() {
    var c = data.company;
    var pr = data.pr;
    var d = data.decision;
    $('companyName').textContent = c.name;
    document.title = 'Purchase Return ' + pr.returnNumber + ' · ' + c.name;
    $('returnNumber').textContent = pr.returnNumber;
    $('supplierName').textContent = data.supplier.name;

    // Status
    var s = data.state;
    if (s === 'awaiting') banner('', 'Part of your delivery did not pass our quality check. Please tell us how you will settle it: send replacement goods, or accept a debit note.');
    else if (s === 'replacement') banner('ok', 'Thank you. You will send replacement goods by ' + day(d.promisedDate) + (d.byName ? ' (answered by ' + d.byName + ', ' + when(d.at) + ')' : '') + '.');
    else if (s === 'replaced') banner('ok', 'The replacement goods have been received. Thank you.');
    else if (s === 'debit_note') banner('ok', 'Debit note ' + (data.debitNote ? data.debitNote.number + ' ' : '') + 'for ' + money(data.debitNote ? data.debitNote.amount : pr.totalAmount) + ' has been raised. Please issue a matching credit note.');
    else if (s === 'settled') banner('ok', 'The debit note has been settled. This return is closed. Thank you.');
    else banner('warn', data.stateMessage || 'This return is not open.');

    // Facts
    var facts = $('facts');
    clear(facts);
    [['Return date', day(pr.date)], ['Our PO', pr.poNumber || '-'], ['Goods receipt', (pr.grnNumber || '-') + (pr.receiptDate ? ' · ' + day(pr.receiptDate) : '')], ['Rejected quantity', totalQty(pr.items)]]
      .concat(pr.goodsReturnedOn ? [['Goods sent back', day(pr.goodsReturnedOn)]] : [])
      .forEach(function (f) { facts.appendChild(el('div', { className: 'fact' }, [el('b', { text: f[0] }), el('span', { text: f[1] })])); });

    // Items
    var body = $('items');
    clear(body);
    pr.items.forEach(function (i) {
      body.appendChild(el('tr', {}, [
        el('td', {}, [el('div', { className: 'item-name', text: i.itemName }), i.specification ? el('div', { className: 'item-spec', text: i.specification }) : null]),
        el('td', { className: 'num', text: num(i.returnQty) + ' ' + i.unit }),
        el('td', {}, [el('span', { className: 'reason', text: i.reason })]),
        el('td', { className: 'num', text: money(i.rate) }),
        el('td', { className: 'num', text: String(i.gstPercent) + '%' }),
        el('td', { className: 'num amount', text: money(i.amount) }),
      ]));
    });

    // Totals
    var rows = $('summaryRows');
    clear(rows);
    [['Value of goods:', pr.subtotal]]
      .concat(pr.isInterState || pr.igstAmount > 0 ? [['IGST:', pr.igstAmount]] : [['CGST:', pr.cgstAmount], ['SGST:', pr.sgstAmount]])
      .forEach(function (row) { rows.appendChild(el('div', { className: 'sum-row' }, [el('span', { className: 'muted-2', text: row[0] }), el('span', { text: money(row[1]) })])); });
    $('grandTotal').textContent = money(pr.totalAmount);

    // Result of the answer
    var out = $('outcome');
    clear(out);
    if (d && d.type === 'replacement') {
      var exp = data.replacement.expectedQty || 0;
      var got = data.replacement.receivedQty || 0;
      out.appendChild(el('div', { className: 'section-title', text: 'Replacement' }));
      var box = outcomeRows([['Promised by', day(d.promisedDate)], ['Received so far', num(got) + ' of ' + num(exp)], d.remarks ? ['Your remarks', d.remarks] : null]);
      var fill = el('div');
      fill.style.width = (exp ? Math.min(100, Math.round((got / exp) * 100)) : 0) + '%'; // CSSOM: allowed by the page's CSP
      box.appendChild(el('div', { className: 'progress' }, [fill]));
      out.appendChild(box);
    } else if (d && d.type === 'debit_note') {
      out.appendChild(el('div', { className: 'section-title', text: 'Debit note' }));
      out.appendChild(outcomeRows([
        ['Debit note', data.debitNote ? data.debitNote.number : '-'],
        ['Date', day(data.debitNote ? data.debitNote.date : d.at)],
        ['Amount', money(data.debitNote ? data.debitNote.amount : pr.totalAmount)],
        d.remarks ? ['Your remarks', d.remarks] : null,
      ]));
    }

    // Answer form
    var can = data.canDecide;
    // #47: dispute offered once, before answering; the buyer's reply is shown afterwards
    $('disputeOption').hidden = !data.canDispute;
    $('disputeOption').disabled = !data.canDispute;
    if (data.dispute) {
      var d = data.dispute;
      var msg = d.resolution === 'upheld' ? 'You disputed the rejection; the buyer re-checked and the rejection stands' + (d.note ? ': ' + d.note : '') + '. Please choose replacement or debit note.'
        : d.resolution === 'accepted' ? 'You disputed the rejection and the buyer accepted it: the goods are kept. Nothing more is needed.'
        : 'You disputed the rejection on ' + new Date(d.at).toLocaleDateString('en-IN') + '. The buyer will reply.';
      $('stateText').textContent = msg;
      $('stateBanner').className = 'banner' + (d.resolution === 'upheld' ? ' warn' : '');
      $('stateBanner').hidden = false;
    }
    $('decideForm').hidden = !can;
    $('footer').hidden = !can;
    if (can) {
      var dateInput = $('promisedDate');
      dateInput.min = isoDate(new Date());
      dateInput.max = isoDate(addDays(new Date(), data.limits.maxPromiseDays));
      $('replacementQty').textContent = totalQty(pr.items);
      $('replacementPo').textContent = pr.poNumber || '-';
      // What the debit note will be: only what is still owed (part may already have been re-delivered)
      var debit = pr.debitNoteAmount != null ? pr.debitNoteAmount : pr.totalAmount;
      $('debitAmount').textContent = money(debit);
      $('debitAmount2').textContent = money(debit);
      if (!$('contactName').value) $('contactName').value = data.supplier.contactName || '';
      showChoice();
    }

    var b = data.buyer;
    $('buyerContact').textContent = b && b.name ? 'Questions? Contact ' + b.name + (b.email ? ' (' + b.email + ')' : '') + '.' : '';
    $('footerCompany').textContent = [c.name, c.address, c.phone, c.email, c.gstin ? 'GSTIN ' + c.gstin : ''].filter(Boolean).join(' · ');
  }

  function showChoice() {
    var t = $('decisionType').value;
    $('dateBox').hidden = t !== 'replacement';
    $('replacementNote').hidden = t !== 'replacement';
    $('debitBox').hidden = t !== 'debit_note';
    $('disputeBox').hidden = t !== 'dispute';
    $('submitBtn').lastChild.textContent = t === 'replacement' ? ' Confirm replacement' : t === 'debit_note' ? ' Accept debit note' : t === 'dispute' ? ' Send my dispute' : ' Send my answer';
  }
  $('decisionType').addEventListener('change', function () { $('decisionType').classList.remove('bad'); hideError(); showChoice(); });

  function setBusy(on) {
    busy = on;
    $('submitBtn').disabled = on;
  }

  $('submitBtn').addEventListener('click', function () {
    if (busy) return;
    hideError();
    var type = $('decisionType').value;
    var body = { type: type, contactName: $('contactName').value.trim(), remarks: $('remarks').value.trim() };
    ['decisionType', 'promisedDate'].forEach(function (id) { $(id).classList.remove('bad'); });
    if (!type) { $('decisionType').classList.add('bad'); showError('Choose replacement or debit note.'); return; }
    if (type === 'replacement') {
      var v = $('promisedDate').value;
      if (!v || v < $('promisedDate').min || v > $('promisedDate').max) {
        $('promisedDate').classList.add('bad');
        showError('Enter the date the replacement will reach us (today or within ' + data.limits.maxPromiseDays + ' days).');
        return;
      }
      body.promisedDate = v;
    } else if (type === 'dispute') {
      var why = $('disputeReason').value.trim();
      if (why.length < 10) { $('disputeReason').classList.add('bad'); showError('Please explain why the goods are acceptable (at least 10 characters).'); return; }
      body.disputeReason = why;
    } else {
      if (!$('acceptAmount').checked) { showError('Please tick that you accept the debit note amount.'); return; }
      body.acceptAmount = true;
    }
    setBusy(true);
    request('POST', '/decision', body).then(function (json) {
      data = json.data;
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function (err) {
      showError(err.message);
      if (err.statusCode === 400 || err.statusCode === 404) load();
    }).then(function () { setBusy(false); });
  });

  load();
})();
