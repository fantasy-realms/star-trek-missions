const ocrLanguages = {
    'en': 'eng',
    'de': 'deu'
}

const SCAN_INTERVAL_MS = 500;
const SCAN_COOLDOWN_MS = 2000;
const CARD_TITLE_FRACTION = 0.22;        // top fraction of the overlay box where the card title is located

const OVERLAY_WIDTH_FRACTION = 0.6;       // overlay box width relative to the container width
const CARD_ASPECT_RATIO = 88 / 63;        // card aspect ratio width:height
const OVERLAY_MAX_HEIGHT_FRACTION = 0.9;  // max overlay box height relative to the container height

const OCR_WORKER_COUNT = 4;               // parallel workers, one image variant per worker
const OCR_UPSCALE_WIDTH = 1600;           // target width of the title strip for OCR
const STRETCH_FACTOR = 2;                 // horizontal stretch of the stretched image variant
const MATCH_THRESHOLD = 0.6;              // minimum score for a card to count as recognized

const VIDEO_READY_STATE = 2;              // HTMLVideoElement.HAVE_CURRENT_DATA
const PIXEL_STRIDE = 4;                   // bytes per pixel (RGBA)
const CHANNEL_MAX = 255;                  // color channel maximum
const LUMA_R = 0.299;                     // luma weight red
const LUMA_G = 0.587;                     // luma weight green
const LUMA_B = 0.114;                     // luma weight blue

const MIN_WORD_LENGTH = 3;                // OCR word counts only from this length on (except '1'/'2')

const OCR_CHAR_WHITELIST = "ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜabcdefghijklmnopqrstuvwxyzäöüß0123456789' -";

let cameraStream = null;
let scanInterval = null;
let scanningCard = false;
let lastCardRecognizedAt = 0;
let successTimeout = null;
let ocrWorkers = [];
let ocrWorkersLang = null;

$(document).ready(function () {
    $('#camera-preview').on('loadedmetadata', function () {
        positionCardOverlay();
    });
    $(window).on('resize', function () {
        positionCardOverlay();
    });
    $('#camera-modal')
        .on('shown.bs.modal', function () {
            positionCardOverlay();
            startScanning();
        })
        .on('hidden.bs.modal', function () {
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

function positionCardOverlay() {
    let container = document.getElementById('camera-container');
    let overlay = document.getElementById('card-overlay');
    if (!container || !overlay) {
        return;
    }
    let cw = container.clientWidth;
    let ch = container.clientHeight;
    if (!cw || !ch) {
        return;
    }
    let w = cw * OVERLAY_WIDTH_FRACTION;
    let h = w * CARD_ASPECT_RATIO;
    if (h > ch * OVERLAY_MAX_HEIGHT_FRACTION) {
        h = ch * OVERLAY_MAX_HEIGHT_FRACTION;
        w = h / CARD_ASPECT_RATIO;
    }
    overlay.style.width = w + 'px';
    overlay.style.height = h + 'px';
    overlay.style.left = ((cw - w) / 2) + 'px';
    overlay.style.top = ((ch - h) / 2) + 'px';
}

function scan() {
    click.play();
    if (navigator?.mediaDevices?.getUserMedia) {
        navigator.mediaDevices.getUserMedia({video: {facingMode: 'environment'}, audio: false})
            .then(function (stream) {
                cameraStream = stream;
                let video = document.getElementById('camera-preview');
                if ('srcObject' in video) {
                    video.srcObject = stream;
                } else {
                    video.src = window.URL.createObjectURL(stream);
                }
                $('#camera-modal').modal('show');
            })
            .catch(function () {
                alert(jQuery.i18n.prop('scan.error'));
            });
    } else {
        alert(jQuery.i18n.prop('scan.error'));
    }
}

function stopCamera() {
    if (cameraStream) {
        cameraStream.getTracks().forEach(function (track) {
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
    void stopOcrWorkers();
}

function showScanSuccess() {
    $('#scan-success').show();
    if (successTimeout) {
        clearTimeout(successTimeout);
    }
    successTimeout = setTimeout(function () {
        $('#scan-success').hide();
        successTimeout = null;
    }, SCAN_COOLDOWN_MS);
}

function updateScanStatus(message) {
    $('#scan-status').html(message);
}

function cardDisplayName(card) {
    let localized = jQuery.i18n.prop(card.id + '.name');
    return (localized && localized !== card.id + '.name') ? localized : card.name;
}

function scanFrame() {
    if (scanningCard || !cameraStream || Date.now() - lastCardRecognizedAt < SCAN_COOLDOWN_MS) {
        return;
    }
    let video = document.getElementById('camera-preview');
    let overlay = document.getElementById('card-overlay');
    if (!video || video.readyState < VIDEO_READY_STATE || !video.videoWidth || !overlay) {
        return;
    }
    scanningCard = true;
    updateScanStatus(jQuery.i18n.prop('scan.searching'));
    let videoRect = video.getBoundingClientRect();
    let overlayRect = overlay.getBoundingClientRect();
    let scaleX = video.videoWidth / videoRect.width;
    let scaleY = video.videoHeight / videoRect.height;
    let sx = Math.max(0, (overlayRect.left - videoRect.left) * scaleX);
    let sy = Math.max(0, (overlayRect.top - videoRect.top) * scaleY);
    let sw = Math.min(video.videoWidth - sx, overlayRect.width * scaleX);
    let sh = Math.min(video.videoHeight - sy, overlayRect.height * CARD_TITLE_FRACTION * scaleY);
    if (sw <= 0 || sh <= 0) {
        scanningCard = false;
        return;
    }
    let canvas = document.createElement('canvas');
    let scale = OCR_UPSCALE_WIDTH / sw;
    canvas.width = Math.round(sw * scale);
    canvas.height = Math.round(sh * scale);
    let ctx = canvas.getContext('2d');
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    let rawImage = canvas.toDataURL('image/png');
    let invertedImage = binarizeCanvas(canvas, true).toDataURL('image/png');
    let stretched = stretchCanvas(canvas, STRETCH_FACTOR);
    let stretchedRawImage = stretched.toDataURL('image/png');
    let stretchedInvertedImage = binarizeCanvas(stretched, true).toDataURL('image/png');
    // one image variant per OCR worker
    recognizeCard([rawImage, invertedImage, stretchedRawImage, stretchedInvertedImage])
        .then(function (card) {
            scanningCard = false;
            if (card) {
                lastCardRecognizedAt = Date.now();
                showScanSuccess();
                updateScanStatus(jQuery.i18n.prop('scan.found') + ': ' + cardDisplayName(card));
                addToView(card.id);
                if (hand.size() >= hand.limit()) {
                    $('#camera-modal').modal('hide');
                }
            }
        })
        .catch(function () {
            scanningCard = false;
        });
}

async function getOcrWorkers() {
    let language = localStorage.getItem('language') || DEFAULT_LANGUAGE;
    let ocrLang = ocrLanguages[language] || ocrLanguages[DEFAULT_LANGUAGE];
    if (ocrWorkers.length > 0 && ocrWorkersLang === ocrLang) {
        return ocrWorkers;
    }
    await stopOcrWorkers();
    let workers = await Promise.all(Array.from({length: OCR_WORKER_COUNT}, function () {
        return Tesseract.createWorker(ocrLang);
    }));
    await Promise.all(workers.map(function (worker) {
        return worker.setParameters({
            tessedit_char_whitelist: OCR_CHAR_WHITELIST
        });
    }));
    ocrWorkers = workers;
    ocrWorkersLang = ocrLang;
    return workers;
}

function stopOcrWorkers() {
    let old = ocrWorkers;
    ocrWorkers = [];
    ocrWorkersLang = null;
    return Promise.all(old.map(function (worker) {
        return worker.terminate();
    })).then(function () {
    });
}

async function recognizeCard(images) {
    let workers = await getOcrWorkers();
    let matches = await Promise.all(images.map(async function (image, ix) {
        let result = await workers[ix].recognize(image);
        return matchCardWithScore(result.data.text);
    }));
    let best = matches[0];
    for (let i = 1; i < matches.length; i++) {
        if (matches[i].ratio > best.ratio || (matches[i].ratio === best.ratio && matches[i].matched > best.matched)) {
            best = matches[i];
        }
    }
    return best.ratio >= MATCH_THRESHOLD ? best.card : null;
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
    for (let i = 0; i < pixels.length; i += PIXEL_STRIDE) {
        let r = invert ? CHANNEL_MAX - pixels[i] : pixels[i];
        let g = invert ? CHANNEL_MAX - pixels[i + 1] : pixels[i + 1];
        let b = invert ? CHANNEL_MAX - pixels[i + 2] : pixels[i + 2];
        pixels[i] = r;
        pixels[i + 1] = g;
        pixels[i + 2] = b;
        sum += LUMA_R * r + LUMA_G * g + LUMA_B * b;
    }
    let threshold = sum / (pixels.length / PIXEL_STRIDE);
    for (let i = 0; i < pixels.length; i += PIXEL_STRIDE) {
        let gray = LUMA_R * pixels[i] + LUMA_G * pixels[i + 1] + LUMA_B * pixels[i + 2];
        let v = gray >= threshold ? CHANNEL_MAX : 0;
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
    let ocrCondensed = ocrText.replace(/[^a-z0-9']/g, '');
    let allCards = {};
    Object.assign(allCards, deck.galaxyCards, deck.missions);
    let bestCard = null;
    let bestRatio = 0;
    let bestMatched = 0;
    for (const id in allCards) {
        const card = allCards[id];
        let candidates = [{value: card.name}];
        if (typeof jQuery !== 'undefined' && jQuery.i18n) {
            let localizedName = jQuery.i18n.prop(id + '.name');
            if (localizedName && localizedName !== id + '.name') {
                candidates.push({value: localizedName});
            }
        }
        for (const candidate of candidates) {
            let score = candidateScore(candidate.value, ocrText, ocrCondensed);
            if (score.ratio > bestRatio || (score.ratio === bestRatio && score.matched > bestMatched)) {
                bestRatio = score.ratio;
                bestMatched = score.matched;
                bestCard = card;
            }
        }
    }
    return {card: bestCard, ratio: bestRatio, matched: bestMatched};
}

function normalizeText(text) {
    return text.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function nameMatchScore(name, ocrText, ocrCondensed) {
    let nameWords = name.split(' ').filter(function (word) {
        return word.length >= MIN_WORD_LENGTH || word === '1' || word === '2';
    });
    if (nameWords.length === 0) {
        return {ratio: 0, matched: 0};
    }
    let matched = 0;
    for (const word of nameWords) {
        if (ocrText.includes(word) || ocrCondensed.includes(word.replace(/[^a-z0-9']/g, ''))) {
            matched++;
        }
    }
    return {ratio: matched / nameWords.length, matched: matched};
}

function candidateScore(value, ocrText, ocrCondensed) {
    return nameMatchScore(normalizeText(value), ocrText, ocrCondensed);
}
