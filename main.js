import './style.css';
import { BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';

const STORAGE_KEY = 'inventaire-dsp.inventories.v1';
const ACTIVE_KEY = 'inventaire-dsp.active-inventory.v1';
const app = document.querySelector('#app');
let inventories = loadInventories();
let activeId = localStorage.getItem(ACTIVE_KEY) || '';
let screen = activeId ? 'active' : 'home';
let historyFilter = '';
let reader = null;
let controls = null;
let scanLocked = false;
let lastCode = '';
let releaseTimer = null;
let duplicateDialogOpen = false;
let audio = null;
let compressor = null;
let toastTimer = null;

function loadInventories() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(value) ? value.filter(item => item && item.id && Array.isArray(item.parcels)) : [];
  } catch { return []; }
}
function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(inventories)); return true; }
  catch { toast('Stockage indisponible ou plein. Exporte tes inventaires pour les sauvegarder.', true); return false; }
}
function activeInventory() { return inventories.find(item => item.id === activeId && item.status === 'active') || null; }
function makeId() { return crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`; }
function formatDate(value, time = false) {
  return new Intl.DateTimeFormat('fr-FR', time ? { dateStyle: 'short', timeStyle: 'short' } : { dateStyle: 'short' }).format(new Date(value));
}
function formatCopyDate(value) {
  return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(value));
}
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function getStats(inventory) {
  const keys = inventory.parcels.map(parcel => parcel.code.trim().toLocaleLowerCase('fr'));
  return {
    reads: keys.length,
    unique: new Set(keys).size,
    duplicates: inventory.parcels.filter(parcel => parcel.duplicate).length
  };
}
function persistActive() {
  try { if (activeId) localStorage.setItem(ACTIVE_KEY, activeId); else localStorage.removeItem(ACTIVE_KEY); }
  catch { toast('Impossible d’enregistrer la session en cours.', true); }
}
function showToast(message, warning = false) {
  let node = document.querySelector('.toast');
  if (!node) { node = document.createElement('div'); node.className = 'toast'; document.body.append(node); }
  node.className = `toast ${warning ? 'warning' : ''}`;
  node.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), 3000);
}

function render() {
  const active = inventories.find(item => item.status === 'active');
  if (screen === 'active' && active) return renderActive(active);

  const done = inventories
    .filter(item => item.status === 'done')
    .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
  const visible = done.filter(item => {
    const q = historyFilter.trim().toLocaleLowerCase('fr');
    if (!q) return true;
    const searchable = `${formatDate(item.startedAt)} ${item.parcels.map(parcel => parcel.code).join(' ')}`.toLocaleLowerCase('fr');
    const compact = value => value.replace(/[\\s./-]/g, '');
    return searchable.includes(q) || compact(searchable).includes(compact(q));
  });
  const totalUnique = done.reduce((sum, item) => sum + getStats(item).unique, 0);

  app.innerHTML = `<main class="shell">
    <header class="topbar">
      <div class="brand-mark">▤</div>
      <div><p class="eyebrow">COLIS PRÉSENTS AU DÉPÔT</p><h1>Inventaire DSP</h1></div>
      <span class="offline"><i></i>Hors ligne</span>
    </header>
    <section class="intro">
      <p class="kicker">CONTRÔLE DE STOCK</p><h2>Mes inventaires</h2>
      <p class="subtext">Scanne chaque colis physiquement présent, puis partage la liste.</p>
    </section>
    <section class="guide">
      <b>Simple et rapide</b>
      <span><i>1</i>S’identifier : XPT et DSP Name</span>
      <span><i>2</i>Scanner chaque colis physiquement présent au dépôt</span>
      <span><i>3</i>Exporter et transmettre le fichier complet</span>
    </section>
    ${active ? `<section class="resume">
      <div><p class="kicker">INVENTAIRE EN COURS</p><strong>${escapeHTML(active.site)} - ${escapeHTML(active.dsp)}</strong>
      <small>${getStats(active).unique} colis uniques · démarré le ${formatDate(active.startedAt)}</small></div>
      <button class="primary-button resume-btn" id="resume">Reprendre</button>
    </section>` : ''}
    <button class="primary-button new-btn" id="new" ${active ? 'disabled' : ''}>＋ Nouvel inventaire</button>
    ${done.length ? `<section class="archive">
      <div class="archive-head"><h3>Inventaires enregistrés</h3><span>${done.length}</span></div>
      <div class="archive-stats"><span><b>${done.length}</b> inventaire${done.length === 1 ? '' : 's'}</span><span><b>${totalUnique}</b> colis uniques cumulés</span></div>
      <label class="history-search"><span aria-hidden="true">⌕</span><input id="history-filter" type="search" placeholder="Rechercher par date ou numéro de colis" value="${escapeHTML(historyFilter)}"><button id="clear-filter" aria-label="Effacer la recherche" ${historyFilter ? '' : 'hidden'}>×</button></label>
      ${visible.length ? visible.map(item => inventoryCard(item)).join('') : `<div class="no-results">Aucun inventaire ne correspond à cette recherche.</div>`}
    </section>` : `<section class="empty"><div class="empty-icon">▤</div><h3>Aucun inventaire enregistré</h3><p>Crée un inventaire pour commencer à relever les colis présents dans un dépôt.</p></section>`}
    <p class="privacy">Les données restent sur cet appareil. Télécharge l’Excel pour archiver ou transmettre le relevé.</p>
  </main>`;

  document.querySelector('#new').addEventListener('click', openNewInventory);
  document.querySelector('#resume')?.addEventListener('click', () => { activeId = active.id; screen = 'active'; persistActive(); render(); });
  const filter = document.querySelector('#history-filter');
  filter?.addEventListener('input', () => {
    const start = filter.selectionStart;
    historyFilter = filter.value;
    render();
    const next = document.querySelector('#history-filter');
    next?.focus(); next?.setSelectionRange(start, start);
  });
  document.querySelector('#clear-filter')?.addEventListener('click', () => { historyFilter = ''; render(); document.querySelector('#history-filter')?.focus(); });
  bindInventoryActions();
}

function inventoryCard(inventory) {
  const stats = getStats(inventory);
  return `<details class="inventory-card">
    <summary>
      <span class="inventory-icon">▤</span>
      <span class="inventory-summary"><b>${escapeHTML(inventory.site)} - ${escapeHTML(inventory.dsp)}</b>
      <small>${formatDate(inventory.startedAt)} · ${stats.unique} colis uniques</small>
      <em>${stats.reads} lectures${stats.duplicates ? ` · ${stats.duplicates} doublon(s) confirmé(s)` : ''}</em></span>
      <span class="arrow">›</span>
    </summary>
    <div class="card-detail">
      <div class="card-actions">
        <button class="mini" data-copy="${inventory.id}">Copier le texte</button>
        <button class="mini" data-excel="${inventory.id}">Télécharger Excel</button>
        <button class="mini danger" data-delete="${inventory.id}">Supprimer</button>
      </div>
      <ol>${inventory.parcels.map(parcel => `<li><span>${escapeHTML(parcel.code)}${parcel.duplicate ? ' <b class="dup-tag">DOUBLON</b>' : ''}</span><small>${formatDate(parcel.date, true)}</small></li>`).join('')}</ol>
    </div>
  </details>`;
}
function bindInventoryActions() {
  document.querySelectorAll('[data-copy]').forEach(button => button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); copyInventory(button.dataset.copy); }));
  document.querySelectorAll('[data-excel]').forEach(button => button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); downloadExcel(button.dataset.excel); }));
  document.querySelectorAll('[data-delete]').forEach(button => button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); deleteInventory(button.dataset.delete); }));
}

function renderActive(inventory) {
  const stats = getStats(inventory);
  app.innerHTML = `<main class="shell active-shell">
    <header class="topbar"><button class="back" id="pause" aria-label="Mettre en pause">‹</button>
      <div><p class="eyebrow">INVENTAIRE EN COURS</p><h1>${escapeHTML(inventory.site)} - ${escapeHTML(inventory.dsp)}</h1></div><span class="live"><i></i>Actif</span>
    </header>
    <section class="count-card"><div><p class="kicker">COLIS UNIQUES</p><strong>${stats.unique}</strong>
      <small>${stats.reads} lectures${stats.duplicates ? ` · ${stats.duplicates} doublon(s) confirmé(s)` : ''}</small></div><span class="count-art">▥</span></section>
    <section class="scan-main"><button class="primary-button scan-btn" id="scan">⌗ Scanner un colis</button>
      <p>Place un code devant la caméra. Un son confirme chaque nouveau colis ; un son différent signale un doublon.</p></section>
    <label class="manual"><span>Ou saisir un numéro manuellement</span><div><input id="manual-code" placeholder="Numéro du colis" autocomplete="off"><button id="manual-add">Ajouter</button></div></label>
    <section class="live-list"><div class="list-head"><h3>Colis de cet inventaire</h3><span>${stats.reads}</span></div>
      ${inventory.parcels.length ? `<ol>${[...inventory.parcels].reverse().map(parcel => `<li><div><b>${escapeHTML(parcel.code)}</b><small>${formatDate(parcel.date, true)}</small></div><div class="parcel-tools">${parcel.duplicate ? '<span class="dup-tag">DOUBLON</span>' : ''}<button class="remove-parcel" data-remove-parcel="${parcel.id}" aria-label="Retirer ${escapeHTML(parcel.code)}">×</button></div></li>`).join('')}</ol>` : `<div class="empty-live"><span class="empty-live-icon">▥</span><b>Prêt pour le premier colis</b><small>Le numéro apparaîtra ici après son scan.</small></div>`}
    </section>
    <footer class="actions finish-sticky"><button class="primary-button finish-button" id="finish" ${stats.reads ? '' : 'disabled'}>Fin de scan</button><p class="footnote">Cela enregistre l’inventaire et ouvre son rapport à l’accueil.</p></footer>
  </main>`;

  document.querySelector('#pause').addEventListener('click', () => { screen = 'home'; render(); showToast('Inventaire mis en pause. Tu pourras le reprendre.'); });
  document.querySelector('#scan').addEventListener('click', openCamera);
  document.querySelector('#manual-add').addEventListener('click', async () => {
    const input = document.querySelector('#manual-code');
    if (input.value.trim()) { await addCode(inventory, input.value.trim()); input.value = ''; }
  });
  document.querySelector('#manual-code').addEventListener('keydown', event => { if (event.key === 'Enter') document.querySelector('#manual-add').click(); });
  document.querySelectorAll('[data-remove-parcel]').forEach(button => button.addEventListener('click', () => removeParcel(inventory, button.dataset.removeParcel)));
  document.querySelector('#finish').addEventListener('click', () => finishInventory(inventory));
}

function openModal(title, description, fields, onContinue) {
  const root = document.createElement('div');
  root.className = 'modal-backdrop';
  root.innerHTML = `<section class="modal" role="dialog" aria-modal="true"><div class="modal-top"><div><p class="eyebrow">INVENTAIRE DSP</p><h2>${title}</h2></div><button class="close-modal" aria-label="Fermer">×</button></div><p class="modal-copy">${description}</p>${fields}<p class="form-error" role="alert"></p><button class="primary-button full" id="modal-submit">Démarrer l’inventaire</button></section>`;
  document.body.append(root);
  root.querySelector('.close-modal').addEventListener('click', () => root.remove());
  root.addEventListener('click', event => { if (event.target === root) root.remove(); });
  root.querySelector('#modal-submit').addEventListener('click', () => onContinue(root));
  return root;
}
function openNewInventory() {
  const fields = `<label class="field">DSP Name<input id="dsp" class="input" placeholder="Cainiao" autocomplete="organization" maxlength="80"></label><label class="field">XPT / dépôt<input id="site" class="input" placeholder="XPT 000" maxlength="80"></label>`;
  const modal = openModal('Nouvel inventaire', 'Saisis le DSP et le XPT du dépôt. La date et l’heure de début seront ajoutées automatiquement.', fields, root => {
    const dsp = root.querySelector('#dsp').value.trim();
    const site = root.querySelector('#site').value.trim();
    if (!dsp || !site) { root.querySelector('.form-error').textContent = 'Renseigne DSP Name et XPT / dépôt pour continuer.'; return; }
    const inventory = { id: makeId(), dsp, site, startedAt: new Date().toISOString(), status: 'active', parcels: [] };
    inventories.push(inventory);
    activeId = inventory.id; screen = 'active';
    if (!save()) { inventories.pop(); activeId = ''; screen = 'home'; return; }
    persistActive(); modal.remove(); render();
  });
  setTimeout(() => modal.querySelector('#dsp').focus(), 50);
}

function duplicateConfirmation(code) {
  return new Promise(resolve => {
    const root = document.createElement('div');
    root.className = 'modal-backdrop duplicate-backdrop';
    root.innerHTML = `<section class="modal duplicate-modal" role="alertdialog" aria-modal="true"><div class="duplicate-symbol">!</div><p class="eyebrow">VÉRIFICATION REQUISE</p><h2>Colis déjà scanné</h2><p class="duplicate-copy">Le numéro <b>${escapeHTML(code)}</b> est déjà dans cet inventaire.</p><p class="duplicate-help">Ignorer pour garder un total exact, ou confirmer pour enregistrer cette relecture comme doublon signalé.</p><div class="duplicate-actions"><button class="secondary-button" data-choice="no">Ignorer</button><button class="primary-button" data-choice="yes">Ajouter le doublon</button></div></section>`;
    document.body.append(root);
    const finish = value => { root.remove(); resolve(value); };
    root.querySelector('[data-choice="no"]').addEventListener('click', () => finish(false));
    root.querySelector('[data-choice="yes"]').addEventListener('click', () => finish(true));
  });
}
async function addCode(inventory, raw) {
  const code = String(raw || '').trim();
  if (!code) return;
  const duplicate = inventory.parcels.some(parcel => parcel.code.trim().toLocaleLowerCase('fr') === code.toLocaleLowerCase('fr'));
  let confirmedDuplicate = false;
  if (duplicate) {
    if (duplicateDialogOpen) return;
    duplicateDialogOpen = true;
    playDuplicate();
    confirmedDuplicate = await duplicateConfirmation(code);
    duplicateDialogOpen = false;
    if (!confirmedDuplicate) { showToast('Doublon ignoré · total inchangé.', true); return; }
  }
  const parcel = { id: makeId(), code, date: new Date().toISOString(), duplicate: confirmedDuplicate };
  inventory.parcels.push(parcel);
  if (!save()) { inventory.parcels.pop(); return; }
  const cameraFinish = document.querySelector('#camera-finish');
  if (cameraFinish) cameraFinish.disabled = false;
  if (!confirmedDuplicate) playSuccess();
  render();
  showToast(confirmedDuplicate ? 'Doublon ajouté et marqué dans le relevé.' : 'Colis ajouté à l’inventaire.');
}
function removeParcel(inventory, parcelId) {
  const parcel = inventory.parcels.find(item => item.id === parcelId);
  if (!parcel || !confirm(`Retirer ${parcel.code} de cet inventaire ?`)) return;
  const previous = inventory.parcels;
  inventory.parcels = previous.filter(item => item.id !== parcelId);
  if (!save()) inventory.parcels = previous;
  render();
  if (inventory.parcels !== previous) showToast('Lecture retirée de l’inventaire.');
}
function finishInventory(inventory) {
  const stats = getStats(inventory);
  if (!confirm(`Fin de scan pour ${inventory.site} - ${inventory.dsp} ?\n${stats.unique} colis uniques · ${stats.reads} lectures. L’inventaire sera enregistré.`)) return;
  closeCamera();
  inventory.status = 'done'; inventory.finishedAt = new Date().toISOString();
  if (!save()) { inventory.status = 'active'; return; }
  activeId = ''; screen = 'home'; persistActive(); render();
  showToast('Inventaire enregistré. Tu peux copier le texte ou télécharger l’Excel.');
}

function unlockSound() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    audio ||= new AudioContextClass();
    if (!compressor) {
      compressor = audio.createDynamicsCompressor();
      compressor.threshold.value = -12; compressor.knee.value = 18; compressor.ratio.value = 8;
      compressor.attack.value = .003; compressor.release.value = .18; compressor.connect(audio.destination);
    }
    if (audio.state === 'suspended') audio.resume();
    const oscillator = audio.createOscillator(), gain = audio.createGain();
    gain.gain.value = .00001; oscillator.connect(gain); gain.connect(compressor);
    oscillator.start(); oscillator.stop(audio.currentTime + .02);
  } catch {}
}
function playTone(startHz, endHz, offset = 0, type = 'sine', duration = .14) {
  try {
    unlockSound(); if (!audio || !compressor) return;
    const start = audio.currentTime + offset, oscillator = audio.createOscillator(), gain = audio.createGain();
    oscillator.type = type; oscillator.frequency.setValueAtTime(startHz, start); oscillator.frequency.exponentialRampToValueAtTime(endHz, start + duration);
    gain.gain.setValueAtTime(.0001, start); gain.gain.exponentialRampToValueAtTime(.92, start + .006); gain.gain.exponentialRampToValueAtTime(.0001, start + duration);
    oscillator.connect(gain); gain.connect(compressor); oscillator.start(start); oscillator.stop(start + duration + .01);
  } catch {}
}
function playSuccess() { playTone(1000, 1450, 0, 'sine', .11); playTone(1480, 2050, .12, 'sine', .16); }
function playDuplicate() { playTone(510, 360, 0, 'sawtooth', .15); playTone(345, 220, .17, 'sawtooth', .22); }

function openCamera() {
  unlockSound(); closeCamera(); scanLocked = false; lastCode = '';
  const root = document.createElement('section');
  root.className = 'camera-overlay';
  root.innerHTML = `<header class="camera-head"><button class="back" id="camera-close" aria-label="Fermer le scanner">‹</button><div><b>SCANNER L’INVENTAIRE</b><small>QR code et Code 128</small></div><span class="spacer"></span></header><div class="camera-view"><video autoplay muted playsinline id="video"></video><div class="camera-message" id="camera-message">Démarrage de la caméra…</div><button class="torch" id="torch" aria-label="Allumer la torche">☼</button></div><div class="camera-bottom"><div class="sound-hint"><button id="test-sound">♪ Tester le son</button><span>Un bip confirme chaque nouveau colis</span></div><button id="camera-finish" class="camera-finish" ${activeInventory()?.parcels.length ? '' : 'disabled'}>Fin de scan</button></div>`;
  document.body.append(root);
  root.querySelector('#camera-close').addEventListener('click', closeCamera);
  root.querySelector('#camera-finish').addEventListener('click', () => { const inventory = activeInventory(); if (inventory) finishInventory(inventory); });
  root.querySelector('#test-sound').addEventListener('click', playSuccess);
  let torch = false;
  root.querySelector('#torch').addEventListener('click', async event => {
    torch = !torch; event.currentTarget.classList.toggle('active', torch);
    event.currentTarget.setAttribute('aria-label', torch ? 'Éteindre la torche' : 'Allumer la torche');
    try { await controls?.switchTorch?.(torch); } catch {}
  });
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) { root.querySelector('#camera-message').textContent = 'La caméra nécessite une adresse HTTPS.'; return; }
  const hints = new Map(); hints.set(DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.QR_CODE, BarcodeFormat.CODE_128]);
  reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 180, delayBetweenScanSuccess: 350 });
  reader.decodeFromConstraints({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } }, root.querySelector('video'), (result, error) => {
    if (result) {
      clearTimeout(releaseTimer); releaseTimer = null;
      const code = result.getText();
      if (!duplicateDialogOpen && (!scanLocked || code !== lastCode)) {
        scanLocked = true; lastCode = code;
        const inventory = activeInventory(); if (inventory) addCode(inventory, code);
      }
    } else if (scanLocked && !releaseTimer) {
      releaseTimer = setTimeout(() => { scanLocked = false; lastCode = ''; releaseTimer = null; }, 450);
    }
  }).then(scanner => {
    controls = scanner;
    const message = document.querySelector('#camera-message'); if (message) message.classList.add('hidden');
  }).catch(error => {
    const message = document.querySelector('#camera-message');
    if (message) message.textContent = error?.name === 'NotAllowedError' ? 'Autorise la caméra dans les réglages Safari.' : 'Caméra indisponible ; tu peux saisir le numéro manuellement.';
  });
}
function closeCamera() {
  try { controls?.stop(); } catch {}
  try { reader?.reset(); } catch {}
  controls = null; reader = null; clearTimeout(releaseTimer); releaseTimer = null;
  document.querySelector('.camera-overlay')?.remove();
}

function buildCopyText(inventory) {
  const date = formatCopyDate(inventory.startedAt);
  return [`${inventory.site} - ${inventory.dsp} / Inventaire ${date} :`, ...inventory.parcels.map(parcel => parcel.code)].join('\n');
}
async function copyInventory(inventoryId) {
  const inventory = inventories.find(item => item.id === inventoryId); if (!inventory) return;
  const text = buildCopyText(inventory);
  try { await navigator.clipboard.writeText(text); }
  catch {
    const field = document.createElement('textarea'); field.value = text; field.style.position = 'fixed'; field.style.opacity = '0';
    document.body.append(field); field.select(); const copied = document.execCommand('copy'); field.remove();
    if (!copied) { showToast('Copie impossible dans ce navigateur.', true); return; }
  }
  showToast('Texte copié, prêt à coller dans ton message.');
}
async function downloadExcel(inventoryId) {
  const inventory = inventories.find(item => item.id === inventoryId); if (!inventory) return;
  try {
    const XLSX = await import('xlsx'), stats = getStats(inventory);
    const summary = [['INVENTAIRE DSP'], ['DSP Name', inventory.dsp], ['XPT / Dépôt', inventory.site], ['Date', formatDate(inventory.startedAt)], ['Colis uniques', stats.unique], ['Lectures', stats.reads], ['Doublons confirmés', stats.duplicates]];
    const details = [['Numéro colis', 'Date et heure du scan', 'Doublon confirmé']];
    inventory.parcels.forEach(parcel => details.push([parcel.code, formatDate(parcel.date, true), parcel.duplicate ? 'Oui' : 'Non']));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(summary), 'Résumé');
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(details), 'Colis');
    const safeName = `${inventory.site}-${inventory.dsp}`.replace(/[^a-z0-9-_]+/gi, '_');
    XLSX.writeFile(workbook, `Inventaire_${safeName}_${formatDate(inventory.startedAt).replaceAll('/', '-')}.xlsx`);
    showToast('Fichier Excel téléchargé.');
  } catch { showToast('Le fichier Excel n’a pas pu être créé. Réessaie.', true); }
}
function deleteInventory(inventoryId) {
  const inventory = inventories.find(item => item.id === inventoryId);
  if (!inventory || !confirm(`Supprimer définitivement cet inventaire et ses ${inventory.parcels.length} lectures ?`)) return;
  const previous = inventories; inventories = inventories.filter(item => item.id !== inventoryId);
  if (!save()) inventories = previous; else render();
}

render();
