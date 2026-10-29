/* Supplier purchase order page: view the order and download the PDF (no confirmation is asked since 2026-10-28).
   Plain JavaScript; values are inserted as text only. */
(function () {
  'use strict';

  var token = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');
  var API = '/vendor-po/api/' + encodeURIComponent(token);
  var data = null;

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
  var istDay = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
  var istFull = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
  function day(v) { return v ? istDay.format(new Date(v)) : '-'; }
  function when(v) { return v ? istFull.format(new Date(v)) + ' IST' : ''; }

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

  function render() {
    var c = data.company;
    var po = data.po;
    var r = data.response;
    $('companyName').textContent = c.name;
    document.title = 'Purchase Order ' + po.poNumber + ' · ' + c.name;
    $('poNumber').textContent = po.poNumber + (po.revision ? ' · Revision ' + po.revision : '');
    $('supplierName').textContent = data.supplier.name;
    $('pdfLink').setAttribute('href', API + '/pdf');

    // Status
    if (data.state === 'open') {
      // An answer given before 2026-10-28 (suppliers confirmed orders then) is still shown
      if (r.status === 'confirmed') banner('ok', 'Confirmed ' + when(r.at) + (r.byName ? ' by ' + r.byName : '') + ' · delivery ' + day(po.confirmedDeliveryDate || po.expectedDeliveryDate) + (r.referenceNo ? ' · your order no. ' + r.referenceNo : '') + '. Thank you.');
      else banner('', (po.revision
        ? 'This is revision ' + po.revision + ' of the order. It replaces the earlier version. Please supply as per this version'
        : 'Please supply as per this order') + ' by ' + day(po.expectedDeliveryDate) + '. Quote ' + po.poNumber + ' on your invoice and delivery challan.');
    } else if (data.state === 'received') {
      banner('ok', data.stateMessage);
    } else if (data.state === 'declined') {
      banner('bad', 'You told the buyer you cannot accept this order: ' + (r.reason || '-') + ' (' + when(r.at) + '). The buyer will send you a revised order or cancel it.');
    } else {
      banner('warn', data.stateMessage || 'This purchase order is not open.');
    }

    // Facts
    var facts = $('facts');
    clear(facts);
    [['PO date', day(po.date)], ['Expected delivery', day(po.expectedDeliveryDate)], ['Payment terms', po.paymentTerms || '-'], ['Transport', po.transport || '-']]
      .concat(po.references.quotation ? [['Your quotation', po.references.quotation]] : [])
      .concat(po.references.rfq ? [['Our RFQ', po.references.rfq]] : [])
      .forEach(function (f) { facts.appendChild(el('div', { className: 'fact' }, [el('b', { text: f[0] }), el('span', { text: f[1] })])); });
    var deliver = $('deliverTo');
    deliver.hidden = !po.deliveryAddress;
    clear(deliver);
    if (po.deliveryAddress) { deliver.appendChild(el('b', { text: 'Deliver to' })); deliver.appendChild(document.createTextNode(po.deliveryAddress)); }

    // Items
    var body = $('items');
    clear(body);
    po.items.forEach(function (i) {
      body.appendChild(el('tr', {}, [
        el('td', {}, [el('div', { className: 'item-name', text: i.itemName }), i.specification ? el('div', { className: 'item-spec', text: i.specification }) : null]),
        el('td', { text: i.hsnCode || '-' }),
        el('td', { className: 'num', text: Number(i.quantity).toLocaleString('en-IN') }),
        el('td', { text: i.unit }),
        el('td', { className: 'num', text: money(i.rate) }),
        el('td', { className: 'num', text: String(i.gstPercent) + '%' }),
        // Before GST, so the lines add up to the taxable value below (same as the buyer's page and the PDF)
        el('td', { className: 'num amount', text: money(i.taxableAmount != null ? i.taxableAmount : i.amount) }),
      ]));
    });

    // Summary
    var rows = $('summaryRows');
    clear(rows);
    [['Taxable value:', po.taxableAmount]]
      .concat(po.isInterState || po.igstAmount > 0 ? [['IGST:', po.igstAmount]] : [['CGST:', po.cgstAmount], ['SGST:', po.sgstAmount]])
      .concat(po.freightCharges > 0 ? [['Freight:', po.freightCharges]] : [])
      .concat(po.packingCharges > 0 ? [['Packing:', po.packingCharges]] : [])
      .concat(po.otherCharges > 0 ? [['Other charges:', po.otherCharges]] : [])
      .forEach(function (row) { rows.appendChild(el('div', { className: 'sum-row' }, [el('span', { className: 'muted-2', text: row[0] }), el('span', { text: money(row[1]) })])); });
    $('grandTotal').textContent = money(po.totalAmount);

    var notes = $('notes');
    clear(notes);
    [['Terms and conditions', po.termsAndConditions], ['Special instructions', po.specialInstructions], ['Please note', 'Quote ' + po.poNumber + ' on your invoice and delivery challan.']]
      .filter(function (n) { return n[1]; })
      .forEach(function (n) { notes.appendChild(el('div', { className: 'note' }, [el('b', { text: n[0] }), el('p', { text: n[1] })])); });

    var b = data.buyer;
    $('buyerContact').textContent = b && b.name ? 'Questions? Contact ' + b.name + (b.email ? ' (' + b.email + ')' : '') + '.' : '';
    $('footerCompany').textContent = [c.name, c.address, c.phone, c.email, c.gstin ? 'GSTIN ' + c.gstin : ''].filter(Boolean).join(' · ');
  }

  load();
})();
