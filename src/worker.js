import { createApp } from './app.js';
import viewerHtml from '../web/viewer.html';
import adminHtml from '../web/admin.html';
import styleCss from '../web/style.css';
import viewerJs from '../web/viewer.js.txt';
import adminJs from '../web/admin.js.txt';
import importJs from '../web/import.js.txt';

export default createApp({ viewerHtml, adminHtml, styleCss, viewerJs, adminJs, importJs });
