Handlebars.registerHelper('i18n', function() {
  let key = '';
  for (let arg in arguments) {
    if (typeof arguments[arg] != 'object') {
        key += arguments[arg];
    }
  }
  try {
    return jQuery.i18n.prop(key);
  } catch (e) {
    return key;
  }
});

Handlebars.registerHelper('ifEquals', function(arg1, arg2, options) {
  return (arg1 == arg2) ? options.fn(this) : options.inverse(this);
});

const languages = {
  'en': 'English',
  'de': 'Deutsch'
}

const ocrLanguages = {
  'en': 'eng',
  'de': 'deu'
}

$(document).ready(function() {
  const lang = localStorage.getItem('language') || 'en'; 
  jQuery.i18n.properties({
    name:'Messages', 
    path:'i18n/', 
    mode:'map',
    cache: true,
    language: lang,
    async: true,
    callback: function() {
      showCards();
      getHandFromQueryString();
      $('#sound-state').change(function () {
        toggleSound();
      });
      $('#camera-preview').on('loadedmetadata', function () {
        positionScanFrame();
      });
      $(window).on('resize', function () {
        positionScanFrame();
      });
      $('#camera-modal').on('shown.bs.modal', function () {
        positionScanFrame();
        startScanning();
      });
      $('#camera-modal').on('hidden.bs.modal', function () {
        stopScanning();
        stopCamera();
      });
      updateLabels(lang);
    }
  });
});

const click = new Audio('sound/click.mp3');
const swoosh = new Audio('sound/swoosh.mp3');
const clear = new Audio('sound/clear.mp3');
const magic = new Audio('sound/magic.mp3');
let actionId = NONE;
let selectedCard = NONE;
let borgCubeIx = NONE;
let cameraStream = null;
let scanInterval = null;
let scanningCard = false;
let ocrWorker = null;
let ocrWorkerLang = null;

function selectLanguage(lang) {
  localStorage.setItem('language', lang);
  jQuery.i18n.properties({
    name:'Messages', 
    path:'i18n/', 
    mode:'map',
    cache: true,
    language: lang,
    async: true,
    callback: function() {
      swoosh.play();
      showCards();
      updateHandView();
      updateLabels(lang);
    }
  });
}

function updateLabels(lang) {
  $('#scan').html(jQuery.i18n.prop('button.scan'));
  $('#clear').html(jQuery.i18n.prop('button.reset'));
  $('#camera-modal-title').html(jQuery.i18n.prop('button.scan'));
  $('#camera-close').html(jQuery.i18n.prop('button.cancel'));
  $('#sound-label').html(jQuery.i18n.prop('button.sound'));
  $('#selected-language').html(languages[lang]);
  $('#language .dropdown-item').removeClass('active');
  $('#lang-' + lang).addClass('active');
}

function reset() {
  clear.play();
  hand.clear();
  showCards();
  updateHandView();
  actionId = NONE;
  selectedCard = NONE;
  borgCubeIx = NONE;
  $("#hand").show();
}

function scan() {
  click.play();
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then(function(stream) {
        cameraStream = stream;
        let video = document.getElementById('camera-preview');
        if ('srcObject' in video) {
          video.srcObject = stream;
        } else {
          video.src = window.URL.createObjectURL(stream);
        }
        $('#camera-modal').modal('show');
      })
      .catch(function() {
        alert(jQuery.i18n.prop('scan.error'));
      });
  } else {
    alert(jQuery.i18n.prop('scan.error'));
  }
}

function stopCamera() {
  if (cameraStream) {
    cameraStream.getTracks().forEach(function(track) {
      track.stop();
    });
    cameraStream = null;
  }
  let video = document.getElementById('camera-preview');
  if (video) {
    video.srcObject = null;
  }
}

const SCAN_INTERVAL_MS = 500;

function startScanning() {
  scanInterval = setInterval(scanFrame, SCAN_INTERVAL_MS);
  scanFrame();
}

function stopScanning() {
  if (scanInterval) {
    clearInterval(scanInterval);
    scanInterval = null;
  }
  scanningCard = false;
  if (ocrWorker) {
    ocrWorker.terminate();
    ocrWorker = null;
    ocrWorkerLang = null;
  }
}

function updateScanStatus(message) {
  $('#scan-status').html(message);
}

function positionScanFrame() {
  let container = document.getElementById('camera-container');
  let frame = document.getElementById('scan-frame');
  if (!container || !frame) {
    return;
  }
  let cw = container.clientWidth;
  let ch = container.clientHeight;
  if (!cw || !ch) {
    return;
  }
  let w = cw * 0.5;
  let h = ch * 0.3;
  frame.style.width = w + 'px';
  frame.style.height = h + 'px';
  frame.style.left = ((cw - w) / 2) + 'px';
  frame.style.top = ((ch - h) / 2) + 'px';
}

function scanFrame() {
  if (scanningCard || !cameraStream) {
    return;
  }
  let video = document.getElementById('camera-preview');
  let frame = document.getElementById('scan-frame');
  if (!video || video.readyState < 2 || !video.videoWidth || !frame) {
    return;
  }
  scanningCard = true;
  updateScanStatus(jQuery.i18n.prop('scan.searching'));
  let videoRect = video.getBoundingClientRect();
  let frameRect = frame.getBoundingClientRect();
  let scaleX = video.videoWidth / videoRect.width;
  let scaleY = video.videoHeight / videoRect.height;
  let sx = Math.max(0, (frameRect.left - videoRect.left) * scaleX);
  let sy = Math.max(0, (frameRect.top - videoRect.top) * scaleY);
  let sw = Math.min(video.videoWidth - sx, frameRect.width * scaleX);
  let sh = Math.min(video.videoHeight - sy, frameRect.height * scaleY);
  if (sw <= 0 || sh <= 0) {
    scanningCard = false;
    return;
  }
  let canvas = document.createElement('canvas');
  let scale = Math.min(1, 800 / sw);
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  let ctx = canvas.getContext('2d');
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  let imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let pixels = imageData.data;
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 255 - pixels[i];
    pixels[i + 1] = 255 - pixels[i + 1];
    pixels[i + 2] = 255 - pixels[i + 2];
    sum += 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
  }
  let threshold = sum / (pixels.length / 4);
  for (let i = 0; i < pixels.length; i += 4) {
    let gray = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
    let v = gray >= threshold ? 255 : 0;
    pixels[i] = v;
    pixels[i + 1] = v;
    pixels[i + 2] = v;
  }
  ctx.putImageData(imageData, 0, 0);
  recognizeCard(canvas.toDataURL('image/png'))
    .then(function(card) {
      scanningCard = false;
      if (card) {
        updateScanStatus(jQuery.i18n.prop('scan.found') + ': ' + card.name);
        $('#camera-modal').modal('hide');
        addToView(card.id);
      } else {
        updateScanStatus(jQuery.i18n.prop('scan.notfound'));
      }
    })
    .catch(function() {
      scanningCard = false;
      updateScanStatus(jQuery.i18n.prop('scan.notfound'));
    });
}

function getOcrWorker() {
  let ocrLang = ocrLanguages[localStorage.getItem('language') || 'en'] || 'eng';
  if (ocrWorker && ocrWorkerLang === ocrLang) {
    return Promise.resolve(ocrWorker);
  }
  if (ocrWorker) {
    ocrWorker.terminate();
    ocrWorker = null;
  }
  return Tesseract.createWorker(ocrLang).then(function(worker) {
    return worker.setParameters({
      tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜabcdefghijklmnopqrstuvwxyzäöüß0123456789' -"
    }).then(function() {
      ocrWorker = worker;
      ocrWorkerLang = ocrLang;
      return worker;
    });
  });
}

function recognizeCard(image) {
  return getOcrWorker().then(function(worker) {
    return worker.recognize(image).then(function(result) {
      return matchCard(result.data.text);
    });
  });
}

function matchCard(text) {
  let ocrText = normalizeText(text);
  console.log(ocrText);
  let allCards = {};
  Object.assign(allCards, deck.galaxyCards, deck.missions);
  let bestCard = null;
  let bestRatio = 0;
  let bestMatched = 0;
  for (const id in allCards) {
    const card = allCards[id];
    let names = [card.name];
    if (typeof jQuery !== 'undefined' && jQuery.i18n) {
      let localized = jQuery.i18n.prop(id + '.name');
      if (localized && localized !== id + '.name') {
        names.push(localized);
      }
    }
    for (const name of names) {
      let score = nameMatchScore(normalizeText(name), ocrText);
      if (score.ratio > bestRatio || (score.ratio === bestRatio && score.matched > bestMatched)) {
        bestRatio = score.ratio;
        bestMatched = score.matched;
        bestCard = card;
      }
    }
  }
  return bestRatio >= 0.6 ? bestCard : null;
}

function normalizeText(text) {
  return text.toLowerCase().replace(/[^a-z0-9'\- ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function nameMatchScore(name, ocrText) {
  let nameWords = name.split(' ').filter(function(word) { return word.length > 2; });
  if (nameWords.length === 0) {
    return { ratio: 0, matched: 0 };
  }
  let matched = 0;
  for (const word of nameWords) {
    if (ocrText.includes(word)) {
      matched++;
    }
  }
  return { ratio: matched / nameWords.length, matched: matched };
}

function toggleSound() {
  click.muted = swoosh.muted = clear.muted = magic.muted = !click.muted;
  clear.play();
}

function addToView(id) {
  if (hand.addCard(deck.getCardById(id))) {
    click.play();
    updateHandView();
    actionId = NONE;
    selectedCard = NONE;
    borgCubeIx = NONE;
  }
}

function selectFromHand(id) {
  const card = hand.getCardById(id);
  if (actionId === THOUGHT_MAKER) {
    if (card.lifeform.length > 0) {
      selectedCard = card.id;
      magic.play();
      updateHandView();
    }
  } else if (actionId === BORG_CUBE) {
    let borgCube = hand.getCardById(BORG_CUBE);
    if (!card.type.includes('mission') && (borgCube.actionData === undefined || !borgCube.actionData.includes(card.id))) {
      if (borgCube.actionData === undefined) {
        borgCube.actionData = [];
      }
      borgCube.actionData[borgCubeIx] = card.id;
      magic.play();
      updateHandView();
    }
  } else {
    removeFromHand(id);
  }
}

function removeFromHand(id) {
  if (hand.deleteCardById(id)) {
    swoosh.play();
    updateHandView();
  }
}

function updateHandView() {
  let template = Handlebars.compile($("#hand-template").html());
  let score = hand.score();
  let html = template({
    playerCards: hand.cards(),
    thoughtMakerTarget: actionId === THOUGHT_MAKER ? selectedCard : ''
  }, {
    allowProtoMethodsByDefault: true
  });
  $('#hand').html(html);
  if (score >= 0) {
    $('#points').text(('000' + score).slice(-3));
  } else {
    $('#points').text('-' + ('000' + Math.abs(score)).slice(-3));
  }
  $('#cardCount').text(hand.size());
  $('#cardLimit').text(hand.limit());
  updateUrl();
}

function updateUrl() {
  let params = [];
  if (!hand.empty()) {
    params.push('hand=' + hand.toString());
  }
  if (params.length > 0) {
    history.replaceState(null, null, "index.html?" + params.join('&'));
  } else {
    history.replaceState(null, null, "index.html");
  }
}

function getHandFromQueryString() {
  let params = window.location.href.slice(window.location.href.indexOf('?') + 1).split('&');
  for (const element of params) {
    let param = element.split('=');
    if (param[0] === 'hand') {
      hand.loadFromString(decodeURIComponent(param[1]).replace(/ /g, '+'));
    }
  }
  updateHandView();
}

function useCardAction(id) {
  click.play();
  actionId = id;
  selectedCard = NONE;
  borgCubeIx = NONE;
  hand.undoCardAction(id);
  showCards();
  updateHandView();
  $('#card-action-text-' + id).html(jQuery.i18n.prop(id + '.action'));
  $('#card-action-use-' + id).hide();
  $('#card-action-cancel-' + id).show();
}

function cancelCardAction(id) {
  click.play();
  hand.undoCardAction(id)
  actionId = NONE;
  selectedCard = NONE;
  borgCubeIx = NONE;
  $('#card-action-cancel-' + id).hide();
  $('#card-action-use-' + id).show();
  showCards();
  updateHandView();
}

function useBorgCube(ix) {
  click.play();
  actionId = BORG_CUBE;
  borgCubeIx = ix;
  selectedCard = NONE;
  let borgCube = hand.getCardById(BORG_CUBE);
  if (borgCube.actionData !== undefined) {
    delete borgCube.actionData[ix];
  }
  showCards();
  updateHandView();
  $('#card-action-text-M02').html(jQuery.i18n.prop('M02.action'));
  $('#borg-cube-' + ix).hide();
  $('#cancel-borg-cube-' + ix).show();
}

function cancelBorgCube(ix) {
  click.play();
  actionId = NONE;
  borgCubeIx = NONE;
  selectedCard = NONE;
  let borgCube = hand.getCardById(BORG_CUBE);
  if (borgCube.actionData !== undefined) {
    delete borgCube.actionData[ix];
  }
  showCards();
  updateHandView();
}

function modifyUnidentifiedShip() {
  let unidentifiedShip = hand.getCardById(UNIDENTIFIED_SHIP);
  if (unidentifiedShip !== undefined) {
    magic.play();
    unidentifiedShip.actionData = [$('#G48-type').val(), $('#G48-lifeform').val(), $('#G48-affiliation').val(), $('#G48-specialty').val()];
    updateHandView();  
  }
}

function modifyThoughtMakerAffiliation() {
  let thoughtMaker = hand.getCardById(THOUGHT_MAKER);
  if (thoughtMaker !== undefined) {
    magic.play();
    thoughtMaker.actionData = [selectedCard, $('#G41-affiliation').val()];
    updateHandView();
  }
}

function showCards(types) {
  let template = Handlebars.compile($("#cards-template").html());
  let html = template({
    types: deck.getCardsByType(types),
  }, {
    allowProtoMethodsByDefault: true
  });
  $('#cards').html(html);
}
