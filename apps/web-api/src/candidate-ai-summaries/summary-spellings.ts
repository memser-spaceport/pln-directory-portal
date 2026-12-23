/** Spellings of one thing. Any of them in the source allows the others. Lower case, no accents. */
export const SAME_THING: string[][] = [
  ['postgres', 'postgresql', 'psql'],
  ['javascript', 'js'],
  ['typescript', 'ts'],
  ['kubernetes', 'k8s'],
  ['golang', 'go'],
  ['aws', 'amazon web services'],
  ['gcp', 'google cloud', 'google cloud platform'],
  ['ml', 'machine learning', 'aprendizaje automatico', '機械学習'],
  ['ai', 'artificial intelligence', 'inteligencia artificial', '人工知能'],
  ['ui', 'user interface', 'user interfaces'],
  ['ux', 'user experience'],
  ['qa', 'quality assurance'],
  ['devrel', 'developer relations'],
  ['ci', 'continuous integration'],
  ['cd', 'continuous delivery', 'continuous deployment'],
  ['p2p', 'peer to peer', 'peer-to-peer'],
  ['zk', 'zero knowledge', 'zero-knowledge', 'zkp', 'zkps'],
  ['vue', 'vue.js', 'vuejs'],
  ['node', 'node.js', 'nodejs'],
  ['next', 'next.js', 'nextjs'],
  ['english', 'ingles', '英語'],
  ['spanish', 'espanol', 'スペイン語'],
  ['japanese', 'japones', '日本語'],
];

const LEGAL_FORM = /,? (?:inc|llc|ltd|limited|gmbh|corp|corporation|plc)\.?$/i;

/** The employer as sent, and with no legal form: "Cal.com, Inc." is written as "Cal.com". */
export const companySpellings = (company: string) =>
  [...new Set([company, company.replace(LEGAL_FORM, '')])].filter(Boolean);

/** More legal forms than `LEGAL_FORM`, also several of them: "Pvt. Ltd.", "Co., Ltd.". */
const LEGAL_FORMS =
  /(?:,? (?:inc|llc|llp|lp|ltd|limited|gmbh|ug|corp|corporation|company|co|plc|ag|kg|se|sa|s\.a|sas|sarl|s\.a\.r\.l|srl|s\.r\.l|sl|s\.l|slu|s\.l\.u|spa|s\.p\.a|bv|b\.v|nv|n\.v|ab|as|a\/s|aps|oy|pty|pvt|pte|private|kk|k\.k)\.?)+$/i;

/** What an answer may call the employer: with no "(YC W19)", ", Berlin", " - Remote", legal form or "The". */
export function employerNames(company: string): string[] {
  const plain = (name: string) => name.replace(LEGAL_FORMS, '').trim();
  const short = company
    .replace(/\s*\(.*$/, '')
    .replace(/\s+[-–—|]\s.*$/, '')
    .trim();
  const names = [company, plain(company), short, plain(short), plain(plain(short).replace(/,.*$/, ''))];
  return [...new Set(names.flatMap((name) => [name, name.replace(/^the\s+/i, '')]))].filter(Boolean);
}
