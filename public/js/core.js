// Shared state: the sync store, the UI state and the unlocked Secrets vault.
import { Sync } from './sync.js';

export const sync = new Sync();

export const newId = () => crypto.randomUUID().replace(/-/g, '');

export const state = {
  route: { tab: 'notes', id: null },
  query: { notes: '', journal: '', links: '', secrets: '', files: '' },
  fileSection: ['audio', 'docs', 'media'].includes(localStorage.getItem('mimnotes.fileSection')) ? localStorage.getItem('mimnotes.fileSection') : 'docs',
  fileFolder: 'all',
  fileOpen: null, // file shown/playing in the Files page
  linkFilter: 'all',
  linkFolder: 'all', // 'all', '' (not in a folder) or a folder id
  linkTag: '', // show only links with this tag
  currentFolder: localStorage.getItem('mimnotes.folder') || '', // where New puts notes
  notesView: localStorage.getItem('mimnotes.notesView') === 'recent' ? 'recent' : 'tree',
  editor: null, // { id, type, day, draft, dirty, mode }
  fullWindow: localStorage.getItem('mimnotes.fullWindow') === '1',
};

export const vault = { key: null, plain: new Map(), lockTimer: null, editing: null, filter: 'all', folder: 'all', revealed: new Set(), changing: false, renderToken: 0,
  quick: undefined, prf: undefined, pendingRaw: null, quickError: null }; // quick unlock: see secrets.js
