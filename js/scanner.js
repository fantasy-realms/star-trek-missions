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
const GRAY_LEVELS = 256;                  // gray value bins for the Otsu histogram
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
    let containerWidth = container.clientWidth;
    let containerHeight = container.clientHeight;
    if (!containerWidth || !containerHeight) {
        return;
    }
    let overlayWidth = containerWidth * OVERLAY_WIDTH_FRACTION;
    let overlayHeight = overlayWidth * CARD_ASPECT_RATIO;
    if (overlayHeight > containerHeight * OVERLAY_MAX_HEIGHT_FRACTION) {
        overlayHeight = containerHeight * OVERLAY_MAX_HEIGHT_FRACTION;
        overlayWidth = overlayHeight / CARD_ASPECT_RATIO;
    }
    overlay.style.width = overlayWidth + 'px';
    overlay.style.height = overlayHeight + 'px';
    overlay.style.left = ((containerWidth - overlayWidth) / 2) + 'px';
    overlay.style.top = ((containerHeight - overlayHeight) / 2) + 'px';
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
    let srcX = Math.max(0, (overlayRect.left - videoRect.left) * scaleX);
    let srcY = Math.max(0, (overlayRect.top - videoRect.top) * scaleY);
    let srcWidth = Math.min(video.videoWidth - srcX, overlayRect.width * scaleX);
    let srcHeight = Math.min(video.videoHeight - srcY, overlayRect.height * CARD_TITLE_FRACTION * scaleY);
    if (srcWidth <= 0 || srcHeight <= 0) {
        scanningCard = false;
        return;
    }
    let canvas = document.createElement('canvas');
    let scale = OCR_UPSCALE_WIDTH / srcWidth;
    canvas.width = Math.round(srcWidth * scale);
    canvas.height = Math.round(srcHeight * scale);
    let ctx = canvas.getContext('2d');
    ctx.drawImage(video, srcX, srcY, srcWidth, srcHeight, 0, 0, canvas.width, canvas.height);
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
    let matches = await Promise.all(images.map(async function (image, index) {
        let result = await workers[index].recognize(image);
        return matchCardWithScore(result.data.text);
    }));
    let best = matches[0];
    for (let index = 1; index < matches.length; index++) {
        if (matches[index].ratio > best.ratio || (matches[index].ratio === best.ratio && matches[index].matched > best.matched)) {
            best = matches[index];
        }
    }
    return best.ratio >= MATCH_THRESHOLD ? best.card : null;
}

function otsuThreshold(histogram, totalPixels) {
    let sum = 0;
    for (let level = 0; level < GRAY_LEVELS; level++) {
        sum += level * histogram[level];
    }
    let sumBackground = 0;
    let weightBackground = 0;
    let bestVariance = -1;
    let threshold = 0;
    for (let level = 0; level < GRAY_LEVELS; level++) {
        weightBackground += histogram[level];
        if (weightBackground === 0) {
            continue;
        }
        let weightForeground = totalPixels - weightBackground;
        if (weightForeground === 0) {
            break;
        }
        sumBackground += level * histogram[level];
        let meanBackground = sumBackground / weightBackground;
        let meanForeground = (sum - sumBackground) / weightForeground;
        let variance = weightBackground * weightForeground * (meanBackground - meanForeground) * (meanBackground - meanForeground);
        if (variance > bestVariance) {
            bestVariance = variance;
            threshold = level;
        }
    }
    return threshold;
}

function binarizeCanvas(source, invert) {
    let canvas = document.createElement('canvas');
    canvas.width = source.width;
    canvas.height = source.height;
    let ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0);
    let imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let pixels = imageData.data;
    let histogram = new Array(GRAY_LEVELS).fill(0);
    let totalPixels = pixels.length / PIXEL_STRIDE;
    for (let index = 0; index < pixels.length; index += PIXEL_STRIDE) {
        let red = invert ? CHANNEL_MAX - pixels[index] : pixels[index];
        let green = invert ? CHANNEL_MAX - pixels[index + 1] : pixels[index + 1];
        let blue = invert ? CHANNEL_MAX - pixels[index + 2] : pixels[index + 2];
        let gray = Math.round(LUMA_R * red + LUMA_G * green + LUMA_B * blue);
        pixels[index] = gray;
        pixels[index + 1] = gray;
        pixels[index + 2] = gray;
        histogram[gray]++;
    }
    let threshold = otsuThreshold(histogram, totalPixels);
    for (let index = 0; index < pixels.length; index += PIXEL_STRIDE) {
        let shade = pixels[index] > threshold ? CHANNEL_MAX : 0;
        pixels[index] = shade;
        pixels[index + 1] = shade;
        pixels[index + 2] = shade;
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

function levenshtein(a, b) {
    if (a === b) return 0;
    let prev = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
        let cur = [i];
        for (let j = 1; j <= b.length; j++) {
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        prev = cur;
    }
    return prev[b.length];
}

function wordMatches(word, ocrText, ocrWords, ocrCondensed) {
    if (ocrText.includes(word)) {
        return true;
    }
    let condensed = word.replace(/[^a-z0-9']/g, '');
    if (condensed && ocrCondensed.includes(condensed)) {
        return true;
    }
    // OCR misreads a single character (e.g. WORF -> WER/WORE)
    if (word.length >= 4 && ocrWords.some(function (ocrWord) {
        return levenshtein(ocrWord, word) <= 1;
    })) {
        return true;
    }
    // OCR merged two words and dropped the first character (e.g. LWAXANA TROI -> WAXANATROI)
    if (word.length >= 5 && condensed && ocrCondensed.includes(condensed.slice(1))) {
        return true;
    }
    return false;
}

function nameMatchScore(name, ocrText, ocrCondensed) {
    let nameWords = name.split(' ').filter(function (word) {
        return word.length >= MIN_WORD_LENGTH || word === '1' || word === '2';
    });
    if (nameWords.length === 0) {
        return {ratio: 0, matched: 0};
    }
    let ocrWords = ocrText.split(' ');
    let matched = 0;
    for (const word of nameWords) {
        if (wordMatches(word, ocrText, ocrWords, ocrCondensed)) {
            matched++;
        }
    }
    return {ratio: matched / nameWords.length, matched: matched};
}

function candidateScore(value, ocrText, ocrCondensed) {
    return nameMatchScore(normalizeText(value), ocrText, ocrCondensed);
}
