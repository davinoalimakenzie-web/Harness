import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;
const HOST = '0.0.0.0';

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

function cleanVcardText(val, maxLen = 120) {
  return String(val || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[;\\]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

app.get('/api/vcard', (req, res) => {
  const name = cleanVcardText(req.query.name || 'Pelanggan Servis', 80);
  const phone = String(req.query.phone || '').replace(/[^\d+]/g, '').slice(0, 24);
  const intl = String(req.query.intl || '').replace(/[^\d+]/g, '').slice(0, 24);
  const note = cleanVcardText(req.query.note || 'Servis Mas Cim', 160);
  const rawFn = String(req.query.fn || 'kontak-pelanggan.vcf').replace(/[^a-zA-Z0-9._-]/g, '_');
  const fileName = rawFn.toLowerCase().endsWith('.vcf') ? rawFn : `${rawFn}.vcf`;

  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${name}`,
    `N:${name};;;;`,
  ];
  if (phone) lines.push(`TEL;TYPE=CELL;TYPE=VOICE;TYPE=PREF:${phone}`);
  if (intl && intl.replace(/^\+/, '') !== phone.replace(/^\+/, '')) {
    lines.push(`TEL;TYPE=WORK;TYPE=VOICE:+${intl.replace(/^\+/, '')}`);
  }
  if (note) lines.push(`NOTE:${note}`);
  lines.push('END:VCARD');

  const ua = String(req.headers['user-agent'] || '');
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  res.setHeader('Content-Type', 'text/vcard; charset=utf-8');
  res.setHeader('Content-Disposition', `${isIos ? 'inline' : 'attachment'}; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(lines.join('\r\n'));
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT}`);
});
