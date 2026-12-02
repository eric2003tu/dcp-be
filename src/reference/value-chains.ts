/**
 * Clusters and value chains with their ISIC codes, from RCA's
 * "ISIC_Code_ClustersValueChain" list (181 value chains in 11 clusters).
 * CMIS uses the same names, so DCS checks CMIS records against this list.
 */
export type Cluster = { id: number; name: string };
export type ValueChain = { id: number; name: string; clusterId: number; isic: string };

export const clusters: Cluster[] = [
  { id: 1, name: "Ubuhinzi" },
  { id: 2, name: "Ubworozi" },
  { id: 3, name: "Kongera no gutunganya umusaruro" },
  { id: 4, name: "Uburobyi bw'amafi" },
  { id: 5, name: "Serivisi" },
  { id: 6, name: "Gutanga Serivisi z'imari" },
  { id: 7, name: "Transiporo" },
  { id: 8, name: "Ubucuruzi n'abaguzi" },
  { id: 9, name: "Ubukorikori n'ubugeni" },
  { id: 10, name: "Ubucukuzi" },
  { id: 11, name: "Ubwubatsi" },
];

/** English names of the clusters, for readers who do not read Kinyarwanda. */
export const CLUSTER_ENGLISH: Record<number, string> = {
  1: "Agriculture",
  2: "Livestock",
  3: "Value addition and processing",
  4: "Fishing",
  5: "Services",
  6: "Financial services",
  7: "Transport",
  8: "Trade",
  9: "Art and craft",
  10: "Mining",
  11: "Construction",
};

const rows: [number, string, number, string][] = [
  [1, "Ibigori", 1, "A011101"],
  [2, "Ibihumyo / ibyobo", 1, "A011304"],
  [3, "Ibirayi, amateke, ibijumba", 1, "A011308"],
  [4, "Ibireti", 1, "A012803"],
  [5, "Ibisheke", 1, "A011401"],
  [6, "Ibishyimbo, Soya, amashaza", 1, "A011102"],
  [7, "Ibiti by'ishyamba (Ubuhumbikiro), gutubura imbuto", 1, "A013001"],
  [8, "Ibobere", 1, "A012504"],
  [9, "Ibyatsi bivamo imibavu (Geranium, Patchouli)", 1, "A012803"],
  [10, "Icyayi", 1, "A012701"],
  [11, "Ikawa", 1, "A012701"],
  [12, "Imboga", 1, "A011307"],
  [13, "Imboga z'amababi", 1, "A011301"],
  [14, "Imbuto (inkeri)", 1, "A012501"],
  [15, "Imbuto (avoka, inanasi, imineke, ipapayi, imyembe)", 1, "A012201"],
  [16, "Imbuto (Pommes n'izindi)", 1, "A012401"],
  [17, "Imyumbati", 1, "A011308"],
  [18, "Indabo", 1, "A011903"],
  [19, "Ingano, uburo", 1, "A011101"],
  [20, "Umuceri", 1, "A011201"],
  [21, "Urutoki", 1, "A012201"],
  [22, "Urubingo", 1, "A011901"],
  [23, "Amafi", 2, "A032101"],
  [24, "Amagweja", 2, "A014904"],
  [25, "Amatungo magufi", 2, "A014401"],
  [26, "Ingurube", 2, "A014501"],
  [27, "Inka", 2, "A014101"],
  [28, "Inkoko z'amagi", 2, "A014602"],
  [29, "Inkoko zitanga inyama", 2, "A014601"],
  [30, "Inkwavu", 2, "A014901"],
  [31, "Inzuki", 2, "A014905"],
  [32, "Amavuta", 3, "C105006"],
  [33, "Divayi", 3, "C110201"],
  [34, "Fromage", 3, "C105008"],
  [35, "Gukora Bougies mu mishashara", 3, "C329012"],
  [36, "Gukora imigati", 3, "C107101"],
  [37, "Gutunganya amakara", 3, "A022004"],
  [38, "Gutunganya amata", 3, "C105001"],
  [39, "Gutunganya Ibiryo by'amatungo", 3, "C108002"],
  [40, "Gutunganya impu", 3, "C101008"],
  [41, "Ifu y'amafi + indagara", 3, "C102001"],
  [42, "Ifu y'amata", 3, "C105003"],
  [43, "Ifu y'ibigori, amasaka, uburo, ingano n'imyumbati", 3, "C106101"],
  [44, "Inzoga zitazwe zidacaniriwe", 3, "C110204"],
  [45, "Umutobe (imbuto n'imboga)", 3, "C103004"],
  [46, "Youguart", 3, "C105007"],
  [47, "Amafi (Tilapia, isambaza, indagara, inshonzi)", 4, "A031101"],
  [48, "Abafundi n'abayede", 5, "F410007"],
  [49, "Airtimes, Me2U", 5, "G474106"],
  [50, "Gucumbikira abantu (Hoteli)", 5, "I551001"],
  [51, "Gucunga Umutekano", 5, "N801005"],
  [52, "Gufata neza imihanda", 5, "N812907"],
  [53, "Guhanagura imyenda no kuyitera ipasi", 5, "S960102"],
  [54, "Guherekeza, kurambagiza, kwambika abageni, ubukwe, ibirori", 5, "S960903"],
  [55, "Guhuza abagurisha n'abagura", 5, "G461002"],
  [56, "Gukodesha imodoka", 5, "H492303"],
  [57, "Gukora isuku mu mihanda", 5, "N812907"],
  [58, "Gukora isuku n'isukura", 5, "N912101"],
  [59, "Gukora no gutunganya ubusitani", 5, "N813001"],
  [60, "Gupakira no gupakurura imizigo", 5, "F410002"],
  [61, "Gupfunyika, gufunika, gufubika ibindi", 5, "N829205"],
  [62, "Gusana amapine y'ibinyabiziga", 5, "G452003"],
  [63, "Gusana Ibikoresho by'itumanaho", 5, "S952201"],
  [64, "Gusukura no gukwirakwiza amazi", 5, "E360003"],
  [65, "Gutanga amahugurwa", 5, "P854901"],
  [66, "Gutanga serivisi z'ikoranabuhanga", 5, "G479102"],
  [67, "Gutegura ubukwe, inama n'ibindi birori", 5, "S960903"],
  [68, "Gutembereza ba mukerarugendo", 5, "N791101"],
  [69, "Gutera amarangi mu myenda", 5, "C131301"],
  [70, "Gutera intanga no kuvura amatungo", 5, "A014103"],
  [
    71,
    "Gutunganya ahantu ho kwidagadurira hubakwa ibibuga by imikino, amasomero, Cinema, Icyumba mberabyombi",
    5,
    "S949701",
  ],
  [72, "Gutunganya amarimbi", 5, "S960303"],
  [73, "Gutunganya inzara, gutunganya uruhu rwo mu maso, massage", 5, "S960203"],
  [74, "Gutunganya no gukora Ibikoresho bikoresha harimo n'ibyitumanaho", 5, "S952101"],
  [75, "Gutwaza ba mukerarugendo imizigo", 5, "H522401"],
  [76, "Ikwirakwiza ry'Imbyino gakondo", 5, "J591301"],
  [77, "Installation y'amashanyarazi no gucuruza ibikoresho by'amashanyarazi", 5, "F432101"],
  [78, "Kogosha no guconga ubwanwa", 5, "S960202"],
  [79, "Koza no guhanagura ibinyabiziga (ikinamba)", 5, "G452002"],
  [80, "Kumesa imisatsi, kogosha n'indi mirimo y'ubwiza", 5, "S960201"],
  [81, "Kwandikira abantu", 5, "C181201"],
  [82, "Kwigisha gutwara ibinyabiziga", 5, "P854909"],
  [83, "Kwizihiza ibitaramo", 5, "R932908"],
  [84, "Mobile banking (Banks agents, Mobile money agent...)", 5, "K661905"],
  [85, "Parkings", 5, "N829908"],
  [86, "Restaurent na Bari", 5, "I561009"],
  [87, "Ububiko/bw'ibintu", 5, "H521001"],
  [88, "Ubujyanama (Ibaruramari, Igenzuramutungo, imisoro)", 5, "M692005"],
  [89, "Ubujyanama bw'ubuzima", 5, "Q869001"],
  [90, "Ubujyanama mu bucuruzi ku mishinga ibyara inyungu", 5, "K661902"],
  [91, "Ubujyanama mu buhinzi n'ubworozi (harimo ikoranabuhanga)", 5, "M749012"],
  [92, "Ubukanishi (Amagare)", 5, "S952901"],
  [93, "Ubukanishi (amapikipiki)", 5, "G454005"],
  [94, "Ubukanishi (imodoka)", 5, "G452001"],
  [95, "Uburezi (Amashuri y'incuke)", 5, "SP851001"],
  [96, "Uburezi (Amashuli yisumbye)", 5, "SP852101"],
  [97, "Uburezi (amashuri abanza)", 5, "SP851002"],
  [98, "Ubutubuzi bw'imbuto hagamijwe kuzikwirakwiza", 5, "A016401"],
  [99, "Ubuvuzi bwa gihanga", 5, "Q869001"],
  [100, "Ubuvuzi bw'amatungo", 5, "M750001"],
  [101, "Ubwikorezi, kujyana ibicuruzwa mu bubiko no kubishikiriza ba nyirabyo", 5, "H522904"],
  [102, "Kuzigama no kugurizanya (Umurenge SACCO)", 6, "K641903"],
  [103, "Kuzigama no kugurizanya (Non Umurenge SACCO)", 6, "K641903"],
  [104, "Gutanga inguzanyo nta kwakira amafaranga abitswa", 6, "K649201"],
  [105, "Transiporo (Amagare)", 7, "H492201"],
  [106, "Transiporo (Amapikipiki)", 7, "H492101"],
  [107, "Transiporo (Buses, Coaster,..)", 7, "H492101"],
  [108, "Transiporo (Camionnettes (imizigo))", 7, "H492301"],
  [109, "Transiporo (Camions (imizigo))", 7, "H492301"],
  [110, "Transiporo (Taxi Voitures)", 7, "H492101"],
  [111, "Transport (Ubwato)", 7, "H501101"],
  [112, "Aho banyera inzoga (Akabari)", 8, "I563005"],
  [113, "Alimentation", 8, "G469001"],
  [114, "Amafi n'ibiyakomokaho", 8, "G463006"],
  [115, "Amagare n'ibyuma byayo", 8, "G464910"],
  [116, "Amagi, imboga, imbuto, inyama, isukari, imigati, amandazi", 8, "G472101"],
  [117, "Amakara", 8, "G466101"],
  [118, "Amata n'ibiyakomokaho + amazi", 8, "A014102"],
  [119, "Cantine", 8, "I562903"],
  [120, "Ibihangano n'ubugeni", 8, "G475205"],
  [121, "Ibikoresho by'ikoranabuhanga n'Itumanaho", 8, "G474105"],
  [122, "Ibikoresho byo mu biro (amakaramu, ikaramu z'igiti, impapuro ..)", 8, "G476103"],
  [123, "Ibikoresho byo mu biro", 8, "G476103"],
  [124, "Ibikoresho byose biguriwe kuri Murandasi", 8, "G479102"],
  [125, "Ibinyobwa (Ibisembuye n'ibidasembuye)", 8, "G472201"],
  [126, "Ibiryo by'amatungo yororwa", 8, "G463013"],
  [127, "Ibyuma bitandukanye", 8, "G466201"],
  [128, "Ifu (ibigori, uburo, amasaka, ingano n'imyumbati)", 8, "G463008"],
  [129, "Imbaho n'ibiti", 8, "G466301"],
  [130, "Imboga n'imbuto", 8, "G472101"],
  [131, "Imirimo ijyanye no kuvunja ifaranga", 8, "K661204"],
  [132, "Imiti y'amatungo", 8, "G464908"],
  [133, "Imyaka (ibigori, ibishyimbo, amasaka, soya, ibirayi)", 8, "G469001"],
  [134, "Imyenda yo kwambara", 8, "G477101"],
  [135, "Inkweto", 8, "G477105"],
  [136, "Inyongeramusaruro (z'ubuhinzi, iz'ubworozi)", 8, "G477304"],
  [137, "Inyongeramusaruro (z'ubuhinzi, iz'ubworozi)", 8, "G466902"],
  [138, "Peteroli n'ibiyikomokaho", 8, "G466101"],
  [139, "Ibikoresho by'ubwubatsi", 8, "G475201"],
  [140, "Supamarketi", 8, "G469001"],
  [141, "Ubuconsho", 8, "G471901"],
  [142, "Umucanga n'amabye by'ubwubatsi", 8, "G466304"],
  [143, "Umuriro w'amashanyarazi", 8, "D351004"],
  [144, "Gufilima no gutunganya amafoto n'amashusho", 9, "J591202"],
  [145, "Gukora amasabune", 9, "C202302"],
  [146, "Gukora decoration", 9, "M741004"],
  [147, "Gukora ibiryo bw'amatungo", 9, "C108002"],
  [148, "Gukora imigongo (imitako)", 9, "G466305"],
  [149, "Gukora imitako yo kwambara (inigi n'amaherena)", 9, "C132903"],
  [150, "Gukora insimburangingo", 9, "C325012"],
  [151, "Gukora piece de rechange mu mapine", 9, "C293001"],
  [152, "Gutaka (amasaro)", 9, "R900003"],
  [153, "Gutegura Ibitaramo by'umuziki", 9, "N823001"],
  [154, "Gutera amarangi, kwandika, gushushanya ku myenda", 9, "R900003"],
  [155, "Gutunganya amabuye y'agaciro", 9, "C243101"],
  [156, "Gutunganya ibikomoka ku byuma, gusudira", 9, "C251104"],
  [157, "Gutunganya impu", 9, "C151101"],
  [158, "Ububaji", 9, "C162901"],
  [159, "Ububoshyi (agaseke, imipira, tapis, intebe, ibirago,...)", 9, "R900003"],
  [160, "Ububumbyi (amapave)", 9, "C239204"],
  [161, "Ububumbyi (Amatafari, amategura, amavaze)", 9, "C239203"],
  [162, "Ubucuzi", 9, "C259101"],
  [163, "Ubudozi bw'imyenda no gufuma", 9, "C132101"],
  [164, "Ubudozi bw'inkweto n'ibindi", 9, "C151204"],
  [165, "Ubugeni bwo guhanga ibintu mu biti cyangwa mu ibumba", 9, "R900003"],
  [166, "Ubuhanzi n'imbyino gakondo", 9, "R900001"],
  [167, "Amabuye y'agaciro (Zahabu, Uranium, Kobaliti)", 10, "B072901"],
  [168, "Amabuye y'agaciro (gasegereti, colta, wolfram)", 10, "B071001"],
  [169, "Amabuye y'ubwubatsi", 10, "B081001"],
  [170, "Gaz", 10, "B062001"],
  [171, "Ishwagara", 10, "C239402"],
  [172, "Kariyeri n'Umucanga", 10, "B081001"],
  [173, "Nyiramugengeri", 10, "B052001"],
  [174, "Peteroli", 10, "B061001"],
  [175, "Amashuri", 11, "F410002"],
  [176, "Biogaz", 11, "F432206"],
  [177, "Ibiraro", 11, "F421003"],
  [178, "Ibitaro", 11, "F410002"],
  [179, "Imihanda", 11, "F421001"],
  [180, "Inzu zitari izo guturamo", 11, "F410002"],
  [181, "Inzu zo guturamo", 11, "F410001"],
];

export const valueChains: ValueChain[] = rows.map(([id, name, clusterId, isic]) => ({
  id,
  name,
  clusterId,
  isic,
}));

/**
 * Compares names the way people type them: case, spaces, apostrophes and
 * punctuation are ignored ("Ubukorikori n ubugeni" = "Ubukorikori n'ubugeni").
 */
export const normalizeName = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]/g, "");

export function findCluster(name: string): Cluster | undefined {
  const wanted = normalizeName(name);
  // CMIS exports cut long cluster names ("Kongera no gutunganya umu…").
  return clusters.find((item) => {
    const own = normalizeName(item.name);
    return own === wanted || (wanted.length >= 12 && own.startsWith(wanted));
  });
}

/** Value chains with this name; a name can exist in more than one cluster. */
export function findValueChains(name: string): ValueChain[] {
  const wanted = normalizeName(name);
  return valueChains.filter((item) => normalizeName(item.name) === wanted);
}

export function clusterName(id: number): string {
  return clusters.find((item) => item.id === id)?.name ?? "";
}

/**
 * ISIC Rev.4 sections, in short words: the letter at the start of each code
 * says the kind of activity.
 */
export const ISIC_SECTIONS: Record<string, string> = {
  A: "Agriculture",
  B: "Mining",
  C: "Manufacturing",
  D: "Energy",
  E: "Water and waste",
  F: "Construction",
  G: "Trade",
  H: "Transport",
  I: "Hotels and food",
  J: "Information and communication",
  K: "Finance",
  M: "Professional services",
  N: "Support services",
  P: "Education",
  Q: "Health",
  R: "Arts and recreation",
  S: "Other services",
};

/** "A011101" → "A · Agriculture". Codes written "SP…" in the source are section S. */
export function isicSection(code: string): string {
  const letter = code.trim().charAt(0).toUpperCase();
  const name = ISIC_SECTIONS[letter];
  return name ? `${letter} · ${name}` : "";
}
