/* Omni Cargo — location picker (simple, Nairobi-only).
   One address line per location. Optional: "Pin on map" (finds the address, lets them drag the
   pin) or "My location". The pin is optional — the quote engine geocodes the typed address with
   Google Maps if no pin was dropped. Address search is biased to the Nairobi metro box, and a pin
   dropped outside it is flagged (we move within Nairobi only for now; Mombasa is coming).
   Enhances <div class="locpick" data-oc-loc="pickup|delivery" data-city="Nairobi"></div>.
   Leaflet is optional (loaded before this file); without it only the address line renders.
   Public API:
     window.OCLoc.read(prefix)          -> { address: "<typed>", coords: "lat,lng" | "" }
     window.OCLoc.complete(prefix)      -> true once an address of 4+ characters is typed
     window.OCLoc.inArea(prefix)        -> false only when a pin exists AND sits outside the Nairobi area
     window.OCLoc.setCity(prefix, city) -> updates the placeholder/hint + map default for that end
     window.OCLoc.reset()               -> clears pins/maps (after "Book another")
     window.OCLoc.refresh()             -> re-measures any open maps
*/
(function () {
  'use strict';
  if (window.OCLoc) return;
  var hasMap = typeof L !== 'undefined';

  var css = [
    '.locpick{margin:4px 0 2px}',
    '.lp-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:8px 0 10px}',
    '.lp-btn{display:inline-flex;align-items:center;gap:6px;font:500 12.5px "IBM Plex Sans",sans-serif;border-radius:999px;padding:8px 13px;cursor:pointer;white-space:nowrap;background:transparent;color:var(--text-mute);border:1px solid var(--hairline-hi);transition:border-color .2s,color .2s,transform .2s}',
    '.lp-btn svg{width:14px;height:14px;flex:none}',
    '.lp-btn:hover{border-color:var(--accent);color:var(--accent);transform:translateY(-1px)}',
    '.lp-btn:focus-visible{outline:2px solid var(--accent-2);outline-offset:3px}',
    '.lp-btn:active{transform:translateY(0)}',
    '.lp-btn.lp-on{border-color:var(--accent);color:var(--accent)}',
    '.lp-hint{font-family:"IBM Plex Mono",monospace;font-size:11px;letter-spacing:.04em;color:var(--text-faint)}',
    '.lp-hint.set{color:var(--accent)}',
    '.lp-hint.bad{color:#FF4D4D}',
    '.lp-map{height:200px;border-radius:14px;overflow:hidden;border:1px solid var(--hairline-hi);background:var(--surface-2);z-index:0;margin:0 0 10px}',
    '.lp-map.lp-hidden{display:none}',
    '.lp-busy{opacity:.6;pointer-events:none}',
    '.lp-pin{background:none;border:0}',
    '.leaflet-container{font-family:"IBM Plex Sans",sans-serif}'
  ].join('');
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  var MAPICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 12-9 12s-9-5-9-12a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';
  var GEOICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';
  var CITY = {
    Nairobi: { c: [-1.2921, 36.8219], z: 11, eg: 'e.g. Waiyaki Way, Westlands' },
    Mombasa: { c: [-4.0435, 39.6682], z: 11, eg: 'e.g. Links Road, Nyali' }   // kept for the corridor relaunch
  };
  // Nairobi metro service area (same box as the quote engine): Ngong · Rongai · Kitengela · Athi River ↔ Limuru · Kiambu · Ruiru · Thika
  var AREA = { south: -1.55, north: -1.00, west: 36.55, east: 37.15 };
  var OUTSIDE_MSG = 'Outside our Nairobi area for now — we move within Nairobi only. Mombasa is coming.';
  function inArea(lat, lng) { lat = +lat; lng = +lng; return !isNaN(lat) && !isNaN(lng) && lat >= AREA.south && lat <= AREA.north && lng >= AREA.west && lng <= AREA.east; }
  var pickers = {};
  var el = function (tag, cls, attrs) { var e = document.createElement(tag); if (cls) e.className = cls; if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); }); return e; };
  var val = function (id) { var e = document.getElementById(id); return e ? e.value.trim() : ''; };

  function initOne(container) {
    var prefix = container.getAttribute('data-oc-loc');
    if (!prefix || pickers[prefix]) return;
    var city = container.getAttribute('data-city') || 'Nairobi';

    var fAddr = el('input', 'f-input', { id: prefix + '_addr', type: 'text', autocomplete: 'street-address', placeholder: '' });
    var tools = el('div', 'lp-tools');
    var pinBtn = el('button', 'lp-btn', { type: 'button' }); pinBtn.innerHTML = MAPICON + '<span>Pin on map</span>';
    var geoBtn = el('button', 'lp-btn', { type: 'button' }); geoBtn.innerHTML = GEOICON + '<span>My location</span>';
    var hint = el('span', 'lp-hint');
    var mapEl = el('div', 'lp-map lp-hidden', { id: 'lpmap_' + prefix });
    var fCoords = el('input', '', { id: prefix + '_coords', type: 'hidden' });

    container.appendChild(fAddr);
    if (hasMap) { tools.appendChild(pinBtn); tools.appendChild(geoBtn); }
    tools.appendChild(hint);
    container.appendChild(tools); container.appendChild(mapEl); container.appendChild(fCoords);

    var map = null, marker = null;
    function say(t, cls) { hint.textContent = t; hint.className = 'lp-hint' + (cls === true ? ' set' : cls ? ' ' + cls : ''); }
    function flagArea(lat, lng) {
      var ok = inArea(lat, lng);
      container.classList.toggle('lp-outside', !ok);
      if (!ok) say(OUTSIDE_MSG, 'bad');
      return ok;
    }
    function setCity(c) {
      if (CITY[c]) city = c;
      fAddr.placeholder = 'Street or building, area — ' + CITY[city].eg;
      if (!fCoords.value) say(hasMap ? 'Pin optional — it makes the quote exact.' : '');
    }
    setCity(city);

    var PIN = hasMap ? L.divIcon({ className: 'lp-pin', iconSize: [30, 40], iconAnchor: [15, 40],
      html: '<svg width="30" height="40" viewBox="0 0 24 32" xmlns="http://www.w3.org/2000/svg"><path d="M12 0C5.37 0 0 5.37 0 12c0 9 12 20 12 20s12-11 12-20C24 5.37 18.63 0 12 0z" fill="#FF6B1A" stroke="#fff" stroke-width="1.6"/><circle cx="12" cy="12" r="4.4" fill="#fff"/></svg>' }) : null;

    function ensureMap() {
      if (map) return map;
      var c = CITY[city];
      map = L.map(mapEl, { scrollWheelZoom: false }).setView(c.c, c.z);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
      map.on('click', function (e) { setPin(e.latlng.lat, e.latlng.lng); });
      return map;
    }
    function showMap() { ensureMap(); mapEl.classList.remove('lp-hidden'); pinBtn.classList.add('lp-on'); setTimeout(function () { map.invalidateSize(); }, 60); }
    function setPin(lat, lng, zoom) {
      showMap();
      lat = +lat; lng = +lng;
      if (marker) marker.setLatLng([lat, lng]);
      else {
        marker = L.marker([lat, lng], { draggable: true, icon: PIN, autoPan: true }).addTo(map);
        marker.on('dragend', function () { var p = marker.getLatLng(); fCoords.value = p.lat.toFixed(6) + ',' + p.lng.toFixed(6); say('Pin set — drag it if it is not exact.', true); flagArea(p.lat, p.lng); });
      }
      fCoords.value = lat.toFixed(6) + ',' + lng.toFixed(6);
      map.setView([lat, lng], zoom || 16);
      say('Pin set — drag it if it is not exact.', true);
      flagArea(lat, lng);
    }
    function findFromAddress() {
      var q = val(prefix + '_addr');
      showMap();
      if (!q) { say('Type the address first, or tap the map to drop the pin.'); return; }
      pinBtn.classList.add('lp-busy');
      var bias = city === 'Nairobi' ? '&viewbox=' + AREA.west + ',' + AREA.north + ',' + AREA.east + ',' + AREA.south + '&bounded=1' : '';
      fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ke' + bias + '&q=' + encodeURIComponent(q + ', ' + city + ', Kenya'))
        .then(function (r) { return r.json(); })
        .then(function (list) {
          pinBtn.classList.remove('lp-busy');
          if (list && list.length) setPin(list[0].lat, list[0].lon, 16);
          else say('Could not find it — tap the map where it is.');
        })
        .catch(function () { pinBtn.classList.remove('lp-busy'); say('Search unavailable — tap the map where it is.'); });
    }
    pinBtn.addEventListener('click', findFromAddress);
    geoBtn.addEventListener('click', function () {
      if (!navigator.geolocation) { showMap(); say('Location not available — tap the map instead.'); return; }
      geoBtn.classList.add('lp-busy'); showMap(); say('Finding you…');
      navigator.geolocation.getCurrentPosition(
        function (pos) { geoBtn.classList.remove('lp-busy'); setPin(pos.coords.latitude, pos.coords.longitude, 17); },
        function () { geoBtn.classList.remove('lp-busy'); say('Could not get your location — tap the map instead.'); },
        { enableHighAccuracy: true, timeout: 9000 }
      );
    });

    pickers[prefix] = {
      setCity: setCity,
      refresh: function () { try { if (map) map.invalidateSize(); } catch (e) {} },
      reset: function () { fCoords.value = ''; container.classList.remove('lp-outside'); if (marker && map) { map.removeLayer(marker); marker = null; } mapEl.classList.add('lp-hidden'); pinBtn.classList.remove('lp-on'); setCity(city); }
    };
  }

  window.OCLoc = {
    read: function (prefix) { return { address: val(prefix + '_addr'), coords: val(prefix + '_coords') }; },
    complete: function (prefix) { return val(prefix + '_addr').length >= 4; },
    inArea: function (prefix) { var c = val(prefix + '_coords'); if (!c) return true; var p = c.split(','); return inArea(p[0], p[1]); },
    setCity: function (prefix, city) { if (pickers[prefix]) pickers[prefix].setCity(city); },
    reset: function () { Object.keys(pickers).forEach(function (k) { pickers[k].reset(); }); },
    refresh: function () { Object.keys(pickers).forEach(function (k) { pickers[k].refresh(); }); }
  };

  function boot() { Array.prototype.forEach.call(document.querySelectorAll('.locpick[data-oc-loc]'), initOne); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
