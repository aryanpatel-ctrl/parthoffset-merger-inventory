/* Supplier quote page: same form as the ERP's "Record Quote". Plain JavaScript; values are inserted as text only. */
(function () {
  'use strict';

  var token = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');
  var API = '/vendor-quote/api/' + encodeURIComponent(token);
  var DRAFT_KEY = 'vq-draft:' + token.slice(0, 16);
  // The allowed GST rates come with the page data (buyer's setting); this list only stands in until it arrives
  var GST_OPTIONS = [0, 0.25, 3, 5, 12, 18, 28, 40];
  // Payment terms are not here: the buyer sets them on the RFQ and the page only shows them
  var HEADER = ['supplierRefNumber', 'quoteDate', 'validUntil', 'freightCharges', 'packingCharges', 'otherCharges', 'remarks'];

  var data = null; // page data from the server
  // Allowed GST rates: the buyer's list from the page data, else the stand-in list
  function gstOptions() { return data && Array.isArray(data.gstRates) && data.gstRates.length ? data.gstRates : GST_OPTIONS; }
  var editing = false;
  var form = null; // { header: {...}, items: [...] }
  var busy = false;
  var dirty = false;
  var timer = null;

  // ------------------------------------------------------------------ helpers
  function $(id) { return document.getElementById(id); }
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.indexOf('on') === 0) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    });
    (children || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function num(v) { if (v === '' || v === null || v === undefined) return null; var n = Number(v); return isFinite(n) ? n : null; }
  function money(v) { return '₹' + (Number(v) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
  var istFmt = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
  var istDay = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
  function ist(v) { return v ? istFmt.format(new Date(v)) + ' IST' : '-'; }
  function day(v) { return v ? istDay.format(new Date(v)) : '-'; }
  function isoDate(d) {
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function today() { return isoDate(new Date()); }

  function request(method, path, body) {
    var opts = { method: method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    if (body instanceof FormData) opts.body = body;
    else if (body) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
    return fetch(API + path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) {
        if (!res.ok || json.status === false) {
          var err = new Error(json.message || (res.status === 429 ? 'Too many requests. Please wait a few minutes.' : 'Something went wrong. Please try again.'));
          err.errors = json.errors || [];
          err.statusCode = res.status;
          throw err;
        }
        return json;
      });
    }, function () {
      var err = new Error('Could not reach the server. Check your internet connection and try again.');
      err.errors = [];
      throw err;
    });
  }

  // ------------------------------------------------------------------ draft (this device only, before the first submit)
  function saveDraft() {
    if (!editing || !form || (data && data.quote)) return;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(form)); $('draftNote').hidden = false; } catch (e) { /* ignore */ }
  }
  function markDirty() { dirty = true; clearTimeout(timer); timer = setTimeout(saveDraft, 400); }
  function loadDraft() { try { var r = localStorage.getItem(DRAFT_KEY); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
  function dropDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ } }

  // ------------------------------------------------------------------ messages
  function showError(message, list) {
    var box = $('errorBox');
    clear(box);
    box.appendChild(el('b', { text: message }));
    if (list && list.length > 1) box.appendChild(el('ul', {}, list.map(function (m) { return el('li', { text: m }); })));
    box.hidden = false;
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function hideError() { $('errorBox').hidden = true; $('itemsError').hidden = true; }
  function setBanner(kind, text, button) {
    var b = $('stateBanner');
    if (!text) { b.hidden = true; return; }
    b.className = 'banner' + (kind ? ' ' + kind : '');
    $('stateText').textContent = text;
    $('editQuoteBtn').hidden = !button;
    if (button) $('editQuoteBtn').textContent = button;
    b.hidden = false;
  }
  function fieldError(input, message) {
    input.classList.add('bad');
    var fc = input.closest('.fc') || input.closest('td');
    if (fc && message && !fc.querySelector('.field-err')) fc.appendChild(el('div', { className: 'field-err', text: message }));
  }
  function clearCellError(input) {
    input.classList.remove('bad');
    var td = input.closest('td');
    var err = td && td.querySelector('.field-err');
    if (err) err.remove();
  }
  // Quote quantity may be less than requested (partial supply), never more
  function qtyProblem(it, item) {
    var q = num(it.quotedQty);
    if (!(q > 0)) return 'Required';
    if (q > Number(item.quantity)) return 'Max ' + item.quantity + ' ' + (item.unit || '');
    return null;
  }
  function clearFieldErrors() {
    document.querySelectorAll('.input.bad').forEach(function (n) { n.classList.remove('bad'); });
    document.querySelectorAll('.field-err').forEach(function (n) { n.remove(); });
  }

  // ------------------------------------------------------------------ state
  function fromQuote(q) {
    return {
      header: {
        supplierRefNumber: q.supplierRefNumber || '',
        quoteDate: q.quoteDate ? isoDate(new Date(q.quoteDate)) : today(),
        validUntil: q.validUntil ? isoDate(new Date(q.validUntil)) : '',
        freightCharges: q.freightCharges || 0,
        packingCharges: q.packingCharges || 0,
        otherCharges: q.otherCharges || 0,
        remarks: q.remarks || '',
      },
      items: data.rfq.items.map(function (item, i) {
        var x = q.items.filter(function (it) { return it.rfqItemIndex === i; })[0] || {};
        var available = x.isAvailable !== false;
        return {
          quotedQty: available && x.quotedQty ? x.quotedQty : item.quantity,
          rate: available && x.rate ? x.rate : 0,
          gstPercent: available && x.gstPercent != null ? x.gstPercent : 18,
          deliveryDays: x.deliveryDays != null ? x.deliveryDays : 7,
          isAvailable: available,
          hasAlternateSpec: !!x.hasAlternateSpec,
          offeredGsm: x.offeredGsm == null ? '' : x.offeredGsm,
          offeredSizeLength: x.offeredSizeLength || '',
          offeredSizeWidth: x.offeredSizeWidth || '',
          alternateSpecReason: x.alternateSpecReason || '',
        };
      }),
    };
  }
  function blankForm() {
    return {
      header: { supplierRefNumber: '', quoteDate: today(), validUntil: '', freightCharges: 0, packingCharges: 0, otherCharges: 0, remarks: '' },
      items: data.rfq.items.map(function (item) {
        return { quotedQty: item.quantity, rate: 0, gstPercent: 18, deliveryDays: 7, isAvailable: true, hasAlternateSpec: false, offeredGsm: '', offeredSizeLength: '', offeredSizeWidth: '', alternateSpecReason: '' };
      }),
    };
  }
  function startEdit() {
    editing = true;
    dirty = false;
    if (data.quote) form = fromQuote(data.quote);
    else {
      var draft = loadDraft();
      form = draft && draft.items && draft.items.length === data.rfq.items.length ? draft : blankForm();
      $('draftNote').hidden = !draft;
    }
  }

  // ------------------------------------------------------------------ amounts (the ERP's own GST engine, gst-engine.js)
  function amounts() {
    var gst = (data && data.gst) || {};
    return window.GstEngine.calculateDocument({
      items: form.items.map(function (it) {
        // A supplier that may not charge GST (composition / unregistered) quotes without it
        return { quantity: it.isAvailable ? (num(it.quotedQty) || 0) : 0, rate: num(it.rate) || 0, gstPercent: it.isAvailable && gst.chargesGst !== false ? num(it.gstPercent) : 0 };
      }),
      freightCharges: num(form.header.freightCharges) || 0,
      packingCharges: num(form.header.packingCharges) || 0,
      otherCharges: num(form.header.otherCharges) || 0,
      isInterState: !!gst.isInterState,
      roundOff: !!gst.roundOff,
    });
  }
  // A submitted quotation is shown with its own stored figures (what the buyer has), never re-computed here; the
  // calculation is only the preview while the supplier types (point-in-time rule, 2026-10-24)
  function stored() { return !editing && data && data.quote ? data.quote : null; }
  function storedLine(q, i) { return q.items.filter(function (it) { return it.rfqItemIndex === i; })[0] || null; }
  function line(i) {
    var q = stored();
    if (q) {
      var s = storedLine(q, i);
      return s ? { amount: Number(s.amount) || 0, gst: Number(s.gstAmount) || 0, total: Number(s.totalAmount) || 0 } : { amount: 0, gst: 0, total: 0 };
    }
    var l = amounts().items[i];
    return { amount: l.taxableAmount, gst: l.gstAmount, total: l.amount };
  }
  function totals() {
    var q = stored();
    if (q) {
      var charges = (Number(q.freightCharges) || 0) + (Number(q.packingCharges) || 0) + (Number(q.otherCharges) || 0);
      return { subtotal: Number(q.subtotal) || 0, gst: Number(q.totalGst) || 0, charges: charges, grand: Number(q.grandTotal) || 0 };
    }
    var m = amounts();
    return { subtotal: m.taxableAmount, gst: m.totalGstAmount, charges: m.chargesAmount, grand: m.totalAmount };
  }
  function renderTotals() {
    var t = totals();
    $('sumSubtotal').textContent = money(t.subtotal);
    $('sumGst').textContent = money(t.gst);
    $('sumCharges').textContent = money(t.charges);
    $('grandTotal').textContent = money(t.grand);
    form.items.forEach(function (_, i) {
      var cell = document.querySelector('#itemsForm [data-amount="' + i + '"]');
      if (cell) cell.textContent = money(line(i).total);
    });
  }

  // ------------------------------------------------------------------ load
  function load() {
    return request('GET', '').then(function (json) {
      data = json.data;
      $('loading').hidden = true;
      $('quoteForm').hidden = false;
      editing = false;
      if (data.canSubmit && data.response.status === 'pending') startEdit();
      else form = data.quote ? fromQuote(data.quote) : blankForm();
      render();
    }).catch(function (err) {
      $('loading').hidden = true;
      $('quoteForm').hidden = true;
      $('fatal').hidden = false;
      $('fatalMessage').textContent = err.message;
    });
  }

  // ------------------------------------------------------------------ render
  function render() {
    var c = data.company;
    var q = data.quote;
    var status = data.response.status;
    $('companyName').textContent = c.name;
    document.title = 'Quote · ' + data.rfq.rfqNumber + ' · ' + c.name;
    $('titleText').textContent = editing ? (q ? 'Edit Quote from' : 'Submit Quote from') : 'Quote from';
    $('supplierName').textContent = data.supplier.name;
    $('rfqNumber').textContent = data.rfq.rfqNumber;
    renderDeadline();

    // State bar
    if (editing && q) setBanner('', 'You are changing quotation ' + q.quoteNumber + '. The buyer sees the new version after you press Update Quote.');
    else if (editing) setBanner(null);
    else if (status === 'quoted' && q) {
      setBanner('ok', 'Quotation ' + q.quoteNumber + ' submitted ' + ist(q.lastRevisedAt || q.submittedAt) + (q.revision ? ' (version ' + (q.revision + 1) + ')' : '') + ' · Grand total ' + money(q.grandTotal) + (data.canSubmit ? ' · You can change it until the deadline.' : ''), data.canSubmit ? 'Change Quote' : null);
    } else if (status === 'declined') {
      setBanner('bad', 'You told the buyer you cannot quote: ' + (data.response.declineReason || '-') + '.', data.canSubmit ? 'Submit a quote' : null);
    } else setBanner('warn', data.stateMessage || 'This RFQ is not open for quotations.');
    if (!editing && data.state !== 'open' && status !== 'declined') {
      var b = $('stateBanner');
      b.className = 'banner warn';
      $('stateText').textContent = (data.stateMessage || '') + (q ? ' Your quotation ' + q.quoteNumber + ': ' + money(q.grandTotal) + '.' : '');
      $('editQuoteBtn').hidden = true;
      b.hidden = false;
    }
    renderValidity();
    renderReopened();

    var ins = $('instructions');
    ins.hidden = !data.rfq.specialInstructions;
    ins.textContent = data.rfq.specialInstructions ? 'Instructions from the buyer: ' + data.rfq.specialInstructions : '';

    HEADER.forEach(function (f) {
      var input = $(f);
      input.value = form.header[f] === undefined || form.header[f] === null ? '' : String(form.header[f]);
      input.disabled = !editing;
    });
    $('paymentTerms').value = data.rfq.paymentTermsLabel || data.rfq.paymentTerms || 'Not set';
    $('quoteDate').max = today();
    $('validUntil').min = form.header.quoteDate && form.header.quoteDate > today() ? form.header.quoteDate : today();

    renderItems();
    renderTotals();

    $('formFooter').hidden = !editing;
    $('submitText').textContent = q ? 'Update Quote' : 'Submit Quote';
    $('finalSubmitBtn').textContent = q ? 'Update Quote' : 'Submit Quote';
    $('cancelEditBtn').hidden = !(editing && (q || status === 'declined'));
    $('declineBtn').hidden = !(editing && !q && status !== 'declined');

    var buyer = data.buyer;
    $('buyerContact').textContent = buyer && buyer.name ? 'Questions? Contact ' + buyer.name + (buyer.email ? ' (' + buyer.email + ')' : '') + '.' : '';
    $('footerCompany').textContent = [c.name, c.address, c.phone, c.email, c.gstin ? 'GSTIN ' + c.gstin : ''].filter(Boolean).join(' · ');
  }

  // Quotation validity: shown with the state; expired or expiring quotations can be extended (same rates and terms)
  function renderValidity() {
    var q = data.quote;
    var btn = $('extendBtn');
    if (!q || editing || !data.canExtend) { btn.hidden = true; return; }
    var expired = new Date(q.validUntil).getTime() < Date.now();
    var soon = !expired && new Date(q.validUntil).getTime() - Date.now() < 3 * 864e5;
    var b = $('stateBanner');
    if (b.hidden) { b.className = 'banner' + (expired ? ' bad' : ''); $('stateText').textContent = ''; $('editQuoteBtn').hidden = true; b.hidden = false; }
    var text = $('stateText').textContent;
    var note = expired ? ' Your quotation expired on ' + day(q.validUntil) + '.' : soon ? ' Your quotation is valid until ' + day(q.validUntil) + ' (expires soon).' : ' Valid until ' + day(q.validUntil) + '.';
    if (text.indexOf(note.trim()) === -1) $('stateText').textContent = (text + note).trim();
    if (expired && b.className.indexOf('bad') === -1) b.className = 'banner bad';
    btn.hidden = false;
    btn.textContent = expired ? 'Extend validity' : 'Extend validity';
  }

  // The buyer reopened this quotation for revision (#12): say until when, and what was awarded (must stay offered)
  function renderReopened() {
    var box = $('reopenBanner');
    clear(box);
    if (!data.reopened) { box.hidden = true; return; }
    box.className = 'banner';
    var awarded = (data.awarded || []).map(function (a) {
      var it = data.rfq.items[a.rfqItemIndex] || {};
      return a.quantity + ' ' + (it.unit || '') + ' ' + (it.itemName || '');
    });
    box.appendChild(el('div', {}, [
      el('b', { text: 'The buyer reopened your quotation for revision until ' + ist(data.reopened.until) + '.' }),
      el('div', { text: (data.reopened.reason ? data.reopened.reason + ' ' : '') + 'Change the rates or validity and press Update Quote.' + (awarded.length ? ' You were awarded ' + awarded.join(', ') + ': the revised quotation must still offer at least that.' : '') }),
    ]));
    box.hidden = false;
  }

  function renderDeadline() {
    var box = $('deadline');
    clear(box);
    var ms = new Date(data.rfq.validUntil).getTime() - Date.now();
    box.appendChild(document.createTextNode('Submit before '));
    box.appendChild(el('b', { text: ist(data.rfq.validUntil) }));
    if (data.state === 'open' || data.state === 'deadline_passed') {
      if (ms <= 0) {
        box.appendChild(document.createTextNode(' · '));
        box.appendChild(el('span', { className: 'over', text: 'Deadline passed' }));
      } else {
        var mins = Math.floor(ms / 60000), d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
        box.appendChild(document.createTextNode(' · ' + (d ? d + ' day' + (d === 1 ? '' : 's') + ' ' : '') + (h ? h + ' hr ' : '') + (d ? '' : m + ' min ') + 'left'));
      }
    }
  }

  function select(options, value, attrs, onChange) {
    var s = el('select', Object.assign({ className: 'input sm select', disabled: !editing }, attrs));
    options.forEach(function (o) {
      var opt = el('option', { value: String(o.value), text: o.label });
      if (String(o.value) === String(value)) opt.selected = true;
      s.appendChild(opt);
    });
    s.addEventListener('change', function () { s.classList.remove('bad'); onChange(s.value); });
    return s;
  }
  function input(value, attrs, onChange) {
    var n = el('input', Object.assign({ className: 'input sm', value: value === null || value === undefined ? '' : String(value), disabled: !editing }, attrs));
    n.addEventListener('input', function () { n.classList.remove('bad'); onChange(n.value); });
    return n;
  }

  function renderItems() {
    var body = $('itemsForm');
    clear(body);
    data.rfq.items.forEach(function (item, i) {
      var it = form.items[i];
      var set = function (key) { return function (v) { it[key] = v; renderTotals(); markDirty(); }; };
      var isPaper = item.itemType === 'paper';
      var reqSpec = isPaper && (item.requestedGsm || item.requestedSizeLength)
        ? 'Req: ' + (item.requestedGsm ? item.requestedGsm + ' GSM' : '') + (item.requestedSizeLength && item.requestedSizeWidth ? ' | ' + item.requestedSizeLength + '" x ' + item.requestedSizeWidth + '"' : '')
        : '';

      var row = el('tr', { className: (it.hasAlternateSpec ? 'alt-on' : '') + (isPaper ? ' has-alt' : ''), 'data-index': String(i) }, [
        el('td', {}, [
          el('div', { className: 'item-name' }, [item.itemName, it.hasAlternateSpec ? el('span', { className: 'badge orange', text: 'ALT', title: 'Offering alternate specification' }) : null]),
          el('div', { className: 'item-type', text: item.specification || item.itemType || '' }),
          reqSpec ? el('div', { className: 'item-req', text: reqSpec }) : null,
        ]),
        el('td', { className: 'num', text: String(item.quantity) }),
        el('td', {}, [(function () {
          var q = input(it.quotedQty, { type: 'number', min: '0', max: String(item.quantity), step: 'any', inputmode: 'decimal', 'data-key': 'quotedQty', 'data-row': String(i), 'aria-label': 'Quote quantity', className: 'input sm in-qty' }, function (v) {
            set('quotedQty')(v);
            clearCellError(q);
            var problem = num(v) > Number(item.quantity) ? qtyProblem(it, item) : null;
            if (problem) fieldError(q, problem);
          });
          return q;
        })()]),
        el('td', { text: item.unit }),
        el('td', {}, [(function () {
          var r = input(it.rate, { type: 'number', min: '0', step: '0.01', inputmode: 'decimal', 'data-key': 'rate', 'data-row': String(i), 'aria-label': 'Rate', className: 'input sm in-rate' }, function (v) { set('rate')(v); clearCellError(r); });
          return r;
        })()]),
        el('td', {}, [select(gstOptions().map(function (g) { return { value: g, label: g + '%' }; }), it.gstPercent, { 'data-key': 'gstPercent', 'data-row': String(i), 'aria-label': 'GST %', className: 'input sm select in-gst' }, set('gstPercent'))]),
        el('td', { className: 'num amount', 'data-amount': String(i), text: money(line(i).total) }),
        el('td', {}, [el('div', { className: 'lead' }, [
          input(it.deliveryDays, { type: 'number', min: '0', max: '365', step: '1', inputmode: 'numeric', 'data-key': 'deliveryDays', 'data-row': String(i), 'aria-label': 'Lead time in days', className: 'input sm in-lead' }, set('deliveryDays')),
          el('span', { text: 'days' }),
        ])]),
        el('td', {}, [select([{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], it.isAvailable ? 'yes' : 'no', { 'data-key': 'isAvailable', 'data-row': String(i), 'aria-label': 'Available', className: 'input sm select in-av' }, function (v) {
          it.isAvailable = v === 'yes';
          renderTotals();
          markDirty();
        })]),
      ]);
      body.appendChild(row);

      // Alternate specification row (paper items), as in the ERP form
      if (isPaper) {
        var check = el('input', { type: 'checkbox', disabled: !editing, 'data-key': 'hasAlternateSpec', 'data-row': String(i) });
        check.checked = !!it.hasAlternateSpec;
        check.addEventListener('change', function () { it.hasAlternateSpec = check.checked; markDirty(); renderItems(); renderTotals(); });
        var fields = it.hasAlternateSpec ? el('div', { className: 'alt-fields' }, [
          el('label', { className: 'lead' }, [el('span', { text: 'Offered GSM:' }), input(it.offeredGsm, { type: 'number', min: '0', step: 'any', placeholder: 'GSM', style: null, className: 'input in-lead', 'data-key': 'offeredGsm', 'data-row': String(i) }, set('offeredGsm'))]),
          el('label', { className: 'lead' }, [el('span', { text: 'Offered Size:' }),
            input(it.offeredSizeLength, { placeholder: 'L', maxlength: '30', className: 'input in-lead', 'data-key': 'offeredSizeLength', 'data-row': String(i) }, set('offeredSizeLength')),
            el('span', { text: 'x' }),
            input(it.offeredSizeWidth, { placeholder: 'W', maxlength: '30', className: 'input in-lead', 'data-key': 'offeredSizeWidth', 'data-row': String(i) }, set('offeredSizeWidth'))]),
          el('label', { className: 'lead' }, [el('span', { text: 'Reason:' }), input(it.alternateSpecReason, { placeholder: 'Why alternate spec?', maxlength: '300', className: 'input', 'data-key': 'alternateSpecReason', 'data-row': String(i) }, set('alternateSpecReason'))]),
        ]) : null;
        body.appendChild(el('tr', { className: 'alt-row' + (it.hasAlternateSpec ? ' on' : '') }, [
          el('td', { colspan: '9' }, [el('div', { className: 'alt-line' }, [el('label', { className: 'check' }, [check, 'Offering Alternate Specification']), fields])]),
        ]));
      }
    });
  }

  // ------------------------------------------------------------------ validation
  function validate() {
    clearFieldErrors();
    hideError();
    var problems = [];
    var first = null;
    function bad(node, message, summary) {
      if (node) { fieldError(node, message); if (!first) first = node; }
      if (summary) problems.push(summary);
    }
    var h = form.header;
    if (!h.quoteDate) bad($('quoteDate'), 'Quote date is required', 'Quote date is required');
    else if (h.quoteDate > today()) bad($('quoteDate'), 'Cannot be in the future', 'Quote date cannot be in the future');
    if (!h.validUntil) bad($('validUntil'), 'Validity date is required', 'Validity date is required');
    else if (h.validUntil < today() || (h.quoteDate && h.validUntil < h.quoteDate)) bad($('validUntil'), 'Must be today or later', 'Valid until must be today or later');
    ['freightCharges', 'packingCharges', 'otherCharges'].forEach(function (f) {
      if (h[f] !== '' && h[f] !== null && !(num(h[f]) >= 0)) bad($(f), 'Must be 0 or more', 'Charges must be 0 or more');
    });

    var cell = function (i, key) { return document.querySelector('#itemsForm [data-row="' + i + '"][data-key="' + key + '"]'); };
    var itemProblems = 0;
    var available = 0;
    form.items.forEach(function (it, i) {
      if (!it.isAvailable) return;
      available += 1;
      var before = problems.length;
      var name = data.rfq.items[i].itemName + ': ';
      var qp = qtyProblem(it, data.rfq.items[i]);
      if (qp === 'Required') bad(cell(i, 'quotedQty'), 'Required', name + 'enter the quote quantity');
      else if (qp) bad(cell(i, 'quotedQty'), qp, name + 'we need ' + data.rfq.items[i].quantity + ' ' + (data.rfq.items[i].unit || '') + ', quote that quantity or less');
      if (!(num(it.rate) > 0)) bad(cell(i, 'rate'), 'Required', name + 'enter the rate, or set Available to No if you cannot supply it');
      var dd = num(it.deliveryDays);
      if (dd === null || dd < 0 || dd > 365 || Math.floor(dd) !== dd) bad(cell(i, 'deliveryDays'), null, name + 'lead time must be 0 to 365 days');
      if (it.hasAlternateSpec && String(it.alternateSpecReason || '').trim().length < 3) bad(cell(i, 'alternateSpecReason'), null, name + 'give the reason for the alternate specification');
      if (problems.length > before) itemProblems += 1;
    });
    if (!available) problems.push('Every item is marked as not available. Use "Not able to quote" instead.');
    if (itemProblems || !available) {
      var e = $('itemsError');
      e.textContent = !available ? 'At least one item must be available' : 'Check the items marked in red: quote qty (not more than requested), rate and lead time are needed for every available item (set Available to No for items you cannot supply)';
      e.hidden = false;
    }
    if (first) setTimeout(function () { first.focus({ preventScroll: true }); }, 300);
    return problems;
  }

  function payload() {
    var h = form.header;
    return {
      supplierRefNumber: h.supplierRefNumber,
      quoteDate: h.quoteDate,
      validUntil: h.validUntil,
      deliveryTerms: data.quote ? data.quote.deliveryTerms : '',
      freightCharges: num(h.freightCharges) || 0,
      packingCharges: num(h.packingCharges) || 0,
      otherCharges: num(h.otherCharges) || 0,
      remarks: h.remarks,
      items: form.items.map(function (it, i) {
        var out = { rfqItemIndex: i, isAvailable: !!it.isAvailable };
        if (it.isAvailable) {
          out.quotedQty = num(it.quotedQty);
          out.rate = num(it.rate);
          out.gstPercent = num(it.gstPercent);
          out.deliveryDays = num(it.deliveryDays);
          out.hasAlternateSpec = !!it.hasAlternateSpec;
          if (it.hasAlternateSpec) {
            out.offeredGsm = num(it.offeredGsm);
            out.offeredSizeLength = it.offeredSizeLength || '';
            out.offeredSizeWidth = it.offeredSizeWidth || '';
            out.alternateSpecReason = it.alternateSpecReason || '';
          }
        }
        return out;
      }),
    };
  }

  // ------------------------------------------------------------------ dialogs
  function openDialog(id) { $(id).hidden = false; document.body.style.overflow = 'hidden'; }
  function closeDialog(id) { if (busy) return; $(id).hidden = true; document.body.style.overflow = ''; }

  function openReview() {
    var t = totals();
    var body = $('reviewBody');
    clear(body);
    var quoted = form.items.filter(function (it) { return it.isAvailable; }).length;
    body.appendChild(el('p', { className: 'muted small', text: quoted + ' of ' + form.items.length + ' items quoted · valid until ' + day(form.header.validUntil + 'T00:00:00') + '. You can change it until the deadline.' }));
    if (data.rfq.paymentTermsLabel) body.appendChild(el('p', { className: 'muted small', text: 'Payment terms: ' + data.rfq.paymentTermsLabel + ' (set by the buyer).' }));
    [['Subtotal:', t.subtotal], ['GST:', t.gst], ['Additional Charges:', t.charges]].forEach(function (r) {
      body.appendChild(el('div', { className: 'sum-row' }, [el('span', { className: 'muted-2', text: r[0] }), el('span', { text: money(r[1]) })]));
    });
    body.appendChild(el('hr', { className: 'divider tight' }));
    body.appendChild(el('div', { className: 'sum-row grand' }, [el('span', { text: 'Grand Total:' }), el('span', { text: money(t.grand) })]));
    openDialog('reviewDialog');
    $('finalSubmitBtn').focus();
  }

  function setBusy(on) {
    busy = on;
    ['submitBtn', 'finalSubmitBtn', 'reviewBack', 'declineBtn', 'declineSubmitBtn', 'declineCancelBtn', 'cancelEditBtn'].forEach(function (id) { $(id).disabled = on; });
    $('finalSubmitBtn').textContent = on ? 'Submitting…' : (data && data.quote ? 'Update Quote' : 'Submit Quote');
  }

  function submit() {
    if (busy) return;
    var fd = new FormData();
    fd.append('payload', JSON.stringify(payload()));
    setBusy(true);
    request('POST', '/quote', fd).then(function (json) {
      busy = false;
      closeDialog('reviewDialog');
      data = json.data;
      dropDraft();
      dirty = false;
      editing = false;
      form = fromQuote(data.quote);
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function (err) {
      busy = false;
      closeDialog('reviewDialog');
      showError(err.message, err.errors);
      if (err.statusCode === 409 || err.statusCode === 404) load();
    }).then(function () { setBusy(false); });
  }

  // ------------------------------------------------------------------ events
  HEADER.forEach(function (f) {
    var n = $(f);
    n.addEventListener(n.tagName === 'SELECT' ? 'change' : 'input', function () {
      n.classList.remove('bad');
      var err = n.closest('.fc') && n.closest('.fc').querySelector('.field-err');
      if (err) err.remove();
      form.header[f] = n.value;
      if (/Charges$/.test(f)) renderTotals();
      if (f === 'quoteDate') $('validUntil').min = n.value && n.value > today() ? n.value : today();
      markDirty();
    });
  });

  $('quoteForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!editing || busy) return;
    var problems = validate();
    if (problems.length) { showError(problems.length === 1 ? problems[0] : 'Please check the following:', problems); return; }
    openReview();
  });
  $('finalSubmitBtn').addEventListener('click', submit);
  $('reviewBack').addEventListener('click', function () { closeDialog('reviewDialog'); });
  $('editQuoteBtn').addEventListener('click', function () { startEdit(); hideError(); render(); });
  $('cancelEditBtn').addEventListener('click', function () {
    editing = false;
    dirty = false;
    hideError();
    clearFieldErrors();
    form = data.quote ? fromQuote(data.quote) : blankForm();
    render();
  });

  $('declineBtn').addEventListener('click', function () {
    $('declineReason').value = '';
    $('declineName').value = data.supplier.contactName || '';
    $('declineReason').classList.remove('bad');
    openDialog('declineDialog');
    $('declineReason').focus();
  });
  $('extendBtn').addEventListener('click', function () {
    var q = data.quote;
    var current = q && q.validUntil ? new Date(q.validUntil) : new Date();
    var min = current.getTime() > Date.now() ? new Date(current.getTime() + 864e5) : new Date(Date.now() + 864e5);
    $('extendDate').min = isoDate(min);
    $('extendDate').value = isoDate(new Date(min.getTime() + 13 * 864e5));
    $('extendName').value = data.supplier.contactName || '';
    $('extendDate').classList.remove('bad');
    $('extendNote').textContent = (q ? 'Quotation ' + q.quoteNumber + ' is valid until ' + day(q.validUntil) + '. ' : '') + 'Same rates and terms, valid for longer. If your rates have changed, ask the buyer to reopen the quotation instead.';
    openDialog('extendDialog');
    $('extendDate').focus();
  });
  $('extendCancelBtn').addEventListener('click', function () { closeDialog('extendDialog'); });
  $('extendForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;
    var value = $('extendDate').value;
    clearFieldErrors();
    if (!value) { fieldError($('extendDate'), 'Choose the new validity date'); return; }
    setBusy(true);
    $('extendSubmitBtn').disabled = true;
    request('POST', '/extend', { validUntil: value, contactName: $('extendName').value.trim() }).then(function (json) {
      busy = false;
      closeDialog('extendDialog');
      data = json.data;
      hideError();
      render();
      setBanner('ok', 'Thank you. Quotation ' + (data.quote ? data.quote.quoteNumber : '') + ' is now valid until ' + day(data.quote && data.quote.validUntil) + '.', null);
      renderValidity();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function (err) {
      busy = false;
      closeDialog('extendDialog');
      showError(err.message, err.errors);
    }).then(function () { setBusy(false); $('extendSubmitBtn').disabled = false; });
  });
  $('declineCancelBtn').addEventListener('click', function () { closeDialog('declineDialog'); });
  $('declineForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;
    var reason = $('declineReason').value.trim();
    clearFieldErrors();
    if (reason.length < 5) { fieldError($('declineReason'), 'Please give a short reason (at least 5 characters)'); return; }
    setBusy(true);
    request('POST', '/decline', { reason: reason, contactName: $('declineName').value.trim() }).then(function (json) {
      busy = false;
      closeDialog('declineDialog');
      data = json.data;
      dropDraft();
      dirty = false;
      editing = false;
      form = blankForm();
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function (err) {
      busy = false;
      closeDialog('declineDialog');
      showError(err.message, err.errors);
    }).then(function () { setBusy(false); });
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!$('reviewDialog').hidden) closeDialog('reviewDialog');
    if (!$('declineDialog').hidden) closeDialog('declineDialog');
    if (!$('extendDialog').hidden) closeDialog('extendDialog');
  });
  ['reviewDialog', 'declineDialog', 'extendDialog'].forEach(function (id) {
    $(id).addEventListener('click', function (e) { if (e.target === $(id)) closeDialog(id); });
  });
  window.addEventListener('beforeunload', function (e) {
    if (editing && dirty && !busy) { e.preventDefault(); e.returnValue = ''; }
  });
  setInterval(function () {
    if (!data) return;
    renderDeadline();
    if (data.state === 'open' && new Date(data.rfq.validUntil).getTime() <= Date.now()) load();
  }, 30000);

  load();
})();
