'use strict';
/** QR code + barcode generation. Both encode only the random employee scan_code. */
const crypto = require('crypto');
const QRCode = require('qrcode');
const bwipjs = require('bwip-js');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion
function newScanCode(len = 12) {
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
  return s;
}
const qrPng = (value, size = 360) => QRCode.toBuffer(value, { type: 'png', width: size, margin: 2, errorCorrectionLevel: 'M' });
const qrDataUrl = (value, size = 360) => QRCode.toDataURL(value, { width: size, margin: 2, errorCorrectionLevel: 'M' });
const barcodePng = (value, { height = 14, scale = 3, text = true } = {}) =>
  bwipjs.toBuffer({ bcid: 'code128', text: value, scale, height, includetext: text, textxalign: 'center', paddingwidth: 8, paddingheight: 6, backgroundcolor: 'FFFFFF' });
module.exports = { newScanCode, qrPng, qrDataUrl, barcodePng };
