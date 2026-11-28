// Tag suggestions for links, made on the device from the link's address, title, description and site.
// Three sources: the website itself (github.com → code), topic words in the text (docker, ai, tutorial…),
// and tags you have already used on other links when their word appears in this one.

const SITES = [
  [/(^|\.)github\.com$|(^|\.)gitlab\.com$|(^|\.)bitbucket\.org$/, ['code']],
  [/(^|\.)(youtube\.com|youtu\.be)$/, ['video', 'youtube']],
  [/(^|\.)(vimeo\.com|tiktok\.com|dailymotion\.com)$/, ['video']],
  [/(^|\.)(x\.com|twitter\.com|facebook\.com|instagram\.com|threads\.net|linkedin\.com|bsky\.app)$/, ['social']],
  [/(^|\.)reddit\.com$/, ['reddit']],
  [/(^|\.)(stackoverflow\.com|stackexchange\.com|superuser\.com|serverfault\.com|askubuntu\.com)$/, ['code', 'q-and-a']],
  [/(^|\.)(medium\.com|dev\.to|hashnode\.dev|substack\.com)$/, ['article']],
  [/(^|\.)(npmjs\.com|pypi\.org|crates\.io|hub\.docker\.com)$/, ['code', 'package']],
  [/(^|\.)wikipedia\.org$/, ['wiki']],
  [/(^|\.)(spotify\.com|soundcloud\.com|music\.apple\.com)$/, ['music']],
  [/(^|\.)(amazon\.[a-z.]+|aliexpress\.com|alibaba\.com|ebay\.[a-z.]+|daraz\.com\.bd|temu\.com)$/, ['shopping']],
  [/(^|\.)(coursera\.org|udemy\.com|edx\.org|khanacademy\.org)$/, ['course']],
  [/(^|\.)(figma\.com|dribbble\.com|behance\.net)$/, ['design']],
  [/(^|\.)(news\.ycombinator\.com|bbc\.co\.uk|bbc\.com|cnn\.com|theverge\.com|prothomalo\.com|thedailystar\.net)$/, ['news']],
];

// tag → words that suggest it (matched as whole words, case-insensitive).
const TOPICS = {
  ai: ['ai', 'gpt', 'chatgpt', 'llm', 'llms', 'claude', 'openai', 'gemini', 'ollama', 'deepseek', 'qwen', 'machine learning', 'openrouter', 'copilot', 'agent', 'agents'],
  docker: ['docker', 'dockerfile', 'compose', 'container', 'containers', 'portainer', 'coolify'],
  kubernetes: ['kubernetes', 'k8s', 'helm'],
  linux: ['linux', 'ubuntu', 'debian', 'fedora', 'arch', 'bash', 'shell', 'terminal', 'systemd'],
  windows: ['windows', 'powershell', 'winget'],
  android: ['android', 'apk'],
  apple: ['iphone', 'ios', 'macos', 'mac'],
  homelab: ['proxmox', 'homelab', 'self-hosted', 'selfhosted', 'nas', 'truenas', 'raspberry', 'pi'],
  network: ['network', 'networking', 'router', 'mikrotik', 'vpn', 'wireguard', 'dns', 'firewall'],
  cloud: ['aws', 'azure', 'gcp', 'oracle cloud', 'oci', 'vps', 'cloudflare'],
  automation: ['n8n', 'zapier', 'make.com', 'automation', 'workflow', 'workflows'],
  python: ['python', 'django', 'flask', 'fastapi'],
  javascript: ['javascript', 'js', 'typescript', 'node', 'nodejs', 'react', 'vue', 'svelte', 'next.js', 'nextjs'],
  web: ['html', 'css', 'frontend', 'website', 'pwa', 'tailwind'],
  wordpress: ['wordpress', 'woocommerce', 'elementor'],
  database: ['database', 'sql', 'sqlite', 'postgres', 'postgresql', 'mysql', 'supabase', 'pocketbase', 'firebase', 'mongodb'],
  security: ['security', 'hacking', 'pentest', 'cve', 'password', 'encryption', '2fa'],
  tutorial: ['tutorial', 'guide', 'how to', 'how-to', 'step by step', 'beginner', 'beginners', 'course', 'learn'],
  design: ['design', 'figma', 'ui', 'ux', 'logo', 'font', 'fonts'],
  'video-editing': ['premiere', 'davinci', 'capcut', 'video editing', 'after effects'],
  business: ['business', 'startup', 'ecommerce', 'e-commerce', 'import', 'export', 'sourcing', 'dropshipping', 'niche', 'marketing', 'seo'],
  finance: ['finance', 'money', 'budget', 'invest', 'investing', 'tax', 'bank'],
  study: ['ielts', 'exam', 'study', 'university', 'scholarship'],
  tools: ['tool', 'tools', 'app', 'apps', 'extension', 'plugin', 'open source', 'open-source', 'opensource'],
};

const LANGS = ['typescript', 'javascript', 'python', 'go', 'rust', 'java', 'kotlin', 'swift', 'php', 'ruby', 'c++', 'c#', 'dart', 'shell'];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (text, word) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(word)}($|[^\\p{L}\\p{N}])`, 'iu').test(text);

export function cleanTag(t) {
  return String(t || '').trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, '-').replace(/,/g, '').slice(0, 40);
}

// link: { url, title, description, site }; known: tags used on other links (most used first).
export function suggestTags(link, known = [], limit = 8) {
  const out = [];
  const add = (t) => { if (t && !out.includes(t)) out.push(t); };
  let host = '';
  let path = '';
  try {
    const u = new URL(link.url);
    host = u.hostname.replace(/^www\./, '');
    path = decodeURIComponent(u.pathname).replace(/[-_/]+/g, ' ');
  } catch { /* not a URL yet */ }
  const text = [link.title, link.description, link.site, path].filter(Boolean).join(' \n ');

  for (const [re, tags] of SITES) if (re.test(host)) tags.forEach(add);
  if (/^docs?\.|developer\.|\/docs?\b/i.test(`${host}/${path}`)) add('docs');
  // GitHub previews list the main language in the site line ("GitHub · ★ 1.2k · TypeScript").
  if (/github/i.test(link.site || '')) for (const l of LANGS) if (hasWord(link.site, l)) add(l);
  for (const t of known) if (hasWord(text, t.replace(/-/g, ' ')) || hasWord(text, t)) add(t);
  for (const [tag, words] of Object.entries(TOPICS)) if (words.some((w) => hasWord(text, w))) add(tag);
  return out.slice(0, limit);
}
