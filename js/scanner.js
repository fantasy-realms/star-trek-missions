const ocrLanguages = {
  'en': 'eng',
  'de': 'deu'
}

const SCAN_INTERVAL_MS = 500;
const SCAN_COOLDOWN_MS = 2000;

let cameraStream = null;
let scanInterval = null;
let scanningCard = false;
let lastCardRecognizedAt = 0;
let successTimeout = null;
let ocrWorkers = [];
let ocrWorkersLang = null;

$(document).ready(function() {
  $('#camera-modal').on('shown.bs.modal', function () {
    startScanning();
  });
  $('#camera-modal').on('hidden.bs.modal', function () {
    stopScanning();
    stopCamera();
  });
});

function updateScannerLabels() {
  $('#scan').html(jQuery.i18n.prop('button.scan'));
  $('#camera-modal-title').html(jQuery.i18n.prop('button.scan'));
  $('#camera-close').html(jQuery.i18n.prop('button.cancel'));
}

function updateScanButton() {
  $('#scan').prop('disabled', hand.size() >= hand.limit());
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
  if (successTimeout) {
    clearTimeout(successTimeout);
    successTimeout = null;
  }
  $('#scan-success').hide();
  stopOcrWorkers();
}

function showScanSuccess() {
  $('#scan-success').show();
  if (successTimeout) {
    clearTimeout(successTimeout);
  }
  successTimeout = setTimeout(function() {
    $('#scan-success').hide();
    successTimeout = null;
  }, SCAN_COOLDOWN_MS);
}

function updateScanStatus(message) {
  $('#scan-status').html(message);
}

function scanFrame() {
  if (scanningCard || !cameraStream || Date.now() - lastCardRecognizedAt < SCAN_COOLDOWN_MS) {
    return;
  }
  let video = document.getElementById('camera-preview');
  if (!video || video.readyState < 2 || !video.videoWidth) {
    return;
  }
  scanningCard = true;
  updateScanStatus(jQuery.i18n.prop('scan.searching'));
  let canvas = document.createElement('canvas');
  let scale = Math.min(1, 800 / video.videoWidth);
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  let ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  let rawImage = canvas.toDataURL('image/png');
  let invertedImage = binarizeCanvas(canvas, true).toDataURL('image/png');
  let stretched = stretchCanvas(canvas, 1.5);
  let stretchedRawImage = stretched.toDataURL('image/png');
  let stretchedInvertedImage = binarizeCanvas(stretched, true).toDataURL('image/png');
  recognizeCard([rawImage, invertedImage, stretchedRawImage, stretchedInvertedImage])
    .then(function(card) {
      scanningCard = false;
      if (card) {
        lastCardRecognizedAt = Date.now();
        showScanSuccess();
        updateScanStatus(jQuery.i18n.prop('scan.found') + ': ' + card.name);
        addToView(card.id);
        if (hand.size() >= hand.limit()) {
          $('#camera-modal').modal('hide');
        }
      } else {
        updateScanStatus(jQuery.i18n.prop('scan.notfound'));
      }
    })
    .catch(function() {
      scanningCard = false;
      updateScanStatus(jQuery.i18n.prop('scan.notfound'));
    });
}

function getOcrWorkers() {
  let ocrLang = ocrLanguages[localStorage.getItem('language') || 'en'] || 'eng';
  if (ocrWorkers.length > 0 && ocrWorkersLang === ocrLang) {
    return Promise.resolve(ocrWorkers);
  }
  return stopOcrWorkers().then(function() {
    return Promise.all([0, 1, 2, 3].map(function() {
      return Tesseract.createWorker(ocrLang);
    })).then(function(workers) {
      return Promise.all(workers.map(function(worker) {
        return worker.setParameters({
          tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜabcdefghijklmnopqrstuvwxyzäöüß0123456789' -"
        }).then(function() {
          return worker;
        });
      })).then(function() {
        ocrWorkers = workers;
        ocrWorkersLang = ocrLang;
        return workers;
      });
    });
  });
}

function stopOcrWorkers() {
  let old = ocrWorkers;
  ocrWorkers = [];
  ocrWorkersLang = null;
  return Promise.all(old.map(function(worker) {
    return worker.terminate();
  })).then(function() {});
}

function recognizeCard(images) {
  return getOcrWorkers().then(function(workers) {
    return Promise.all(images.map(function(image, ix) {
      return workers[ix].recognize(image).then(function(result) {
        return matchCardWithScore(result.data.text);
      });
    })).then(function(matches) {
      let best = matches[0];
      for (let i = 1; i < matches.length; i++) {
        if (matches[i].ratio > best.ratio || (matches[i].ratio === best.ratio && matches[i].matched > best.matched)) {
          best = matches[i];
        }
      }
      return best.ratio >= 0.6 ? best.card : null;
    });
  });
}

function binarizeCanvas(source, invert) {
  let canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  let ctx = canvas.getContext('2d');
  ctx.drawImage(source, 0, 0);
  let imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let pixels = imageData.data;
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    let r = invert ? 255 - pixels[i] : pixels[i];
    let g = invert ? 255 - pixels[i + 1] : pixels[i + 1];
    let b = invert ? 255 - pixels[i + 2] : pixels[i + 2];
    pixels[i] = r;
    pixels[i + 1] = g;
    pixels[i + 2] = b;
    sum += 0.299 * r + 0.587 * g + 0.114 * b;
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
  return canvas;
}

function stretchCanvas(source, factor) {
  let canvas = document.createElement('canvas');
  canvas.width = Math.round(source.width * factor);
  canvas.height = source.height;
  let ctx = canvas.getContext('2d');
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function matchCardWithScore(text) {
  let ocrText = normalizeText(text);
  let allCards = {};
  Object.assign(allCards, deck.galaxyCards, deck.missions);
  let bestCard = null;
  let bestRatio = 0;
  let bestMatched = 0;
  for (const id in allCards) {
    const card = allCards[id];
    let candidates = [{ value: card.name, isText: false }];
    if (typeof jQuery !== 'undefined' && jQuery.i18n) {
      let localizedName = jQuery.i18n.prop(id + '.name');
      if (localizedName && localizedName !== id + '.name') {
        candidates.push({ value: localizedName, isText: false });
      }
      let localizedText = jQuery.i18n.prop(id + '.text');
      if (localizedText && localizedText !== id + '.text') {
        candidates.push({ value: localizedText, isText: true });
      }
    }
    for (const candidate of candidates) {
      let score = candidateScore(candidate.value, ocrText, candidate.isText);
      if (score.ratio > bestRatio || (score.ratio === bestRatio && score.matched > bestMatched)) {
        bestRatio = score.ratio;
        bestMatched = score.matched;
        bestCard = card;
      }
    }
  }
  return { card: bestCard, ratio: bestRatio, matched: bestMatched };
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

function candidateScore(value, ocrText, isText) {
  if (isText) {
    return textMatchScore(normalizeText(value), ocrText);
  }
  return nameMatchScore(normalizeText(value), ocrText);
}

function textMatchScore(text, ocrText) {
  let all = text.split(' ').filter(function(word) { return word.length > 4; });
  let words = all.filter(function(word, ix) { return all.indexOf(word) === ix; });
  let matched = 0;
  for (const word of words) {
    if (ocrText.includes(word)) {
      matched++;
    }
  }
  return { ratio: matched >= 4 ? Math.min(1, matched / 6) : 0, matched: matched };
}
