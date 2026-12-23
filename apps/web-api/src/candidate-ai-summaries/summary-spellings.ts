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
