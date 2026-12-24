/**
 * The words the « Sans IA » score knows (basic-cv-score.ts): trades, and the
 * skills, tools, licences and languages an offer asks for, with the ways a CV
 * writes them, in French and in English. Terms are folded (`fold`: lower case,
 * no accents) and match whole words, singular or plural. Only work: never a
 * trait of the person.
 */

export type LexiconEntry = {
  key: string;
  fr: string;
  en: string;
  terms: string[];
};

const entry = (
  key: string,
  fr: string,
  en: string,
  terms: string,
): LexiconEntry => ({ key, fr, en, terms: terms.split('|') });

export const SKILLS: LexiconEntry[] = [
  // Office and management
  entry('excel', 'Excel', 'Excel', 'excel|tableur|spreadsheet'),
  entry('word', 'Word', 'Word', 'microsoft word|ms word|word'),
  entry('powerpoint', 'PowerPoint', 'PowerPoint', 'powerpoint|power point'),
  entry(
    'office',
    'Pack Office',
    'Microsoft Office',
    'pack office|microsoft office|ms office|office 365|microsoft 365|bureautique|suite office',
  ),
  entry(
    'accounting-software',
    'Logiciel comptable',
    'Accounting software',
    'sage|saari|ciel compta|quickbooks|odoo|logiciel comptable|logiciels comptable|logiciel de comptabilite|accounting software',
  ),
  entry('erp', 'ERP', 'ERP', 'erp|sap|odoo|dynamics|oracle erp'),
  entry('crm', 'CRM', 'CRM', 'crm|salesforce|hubspot|zoho'),
  entry(
    'ohada',
    'Comptabilité OHADA',
    'OHADA accounting',
    'ohada|syscohada|syscoa',
  ),
  entry(
    'tax',
    'Fiscalité',
    'Tax',
    'fiscalite|fiscal|fiscale|declarations fiscales|tva|tax|taxation',
  ),
  entry(
    'payroll',
    'Paie',
    'Payroll',
    'paie|bulletins de paie|bulletin de paie|payroll|cnss',
  ),
  entry(
    'bank-reconciliation',
    'Rapprochement bancaire',
    'Bank reconciliation',
    'rapprochement bancaire|rapprochements bancaires|etat de rapprochement|bank reconciliation',
  ),
  entry(
    'invoicing',
    'Facturation',
    'Invoicing',
    'facturation|factures|facture|invoicing|billing',
  ),
  entry(
    'cash',
    'Caisse',
    'Cash handling',
    'caisse|encaissement|encaissements|cash handling|cashier|tpe',
  ),
  entry(
    'stock',
    'Gestion de stock',
    'Stock management',
    'gestion de stock|gestion des stocks|gestion du stock|gestion de stocks|inventaire|inventaires|stock management|inventory',
  ),
  entry(
    'purchasing',
    'Achats',
    'Purchasing',
    'achats|approvisionnement|approvisionnements|procurement|purchasing',
  ),
  entry(
    'project',
    'Gestion de projet',
    'Project management',
    'gestion de projet|gestion de projets|chef de projet|project management|project manager|pmo|pmp|prince2',
  ),
  entry('agile', 'Méthodes agiles', 'Agile', 'agile|scrum|kanban|jira'),
  entry(
    'team',
    'Encadrement d’équipe',
    'Team management',
    "encadrement|management d equipe|management d'equipe|gestion d'equipe|gestion d'equipes|chef d'equipe|team management|team leader|supervision",
  ),
  entry(
    'recruitment',
    'Recrutement',
    'Recruitment',
    'recrutement|recruitment|recruiting|sourcing',
  ),
  entry(
    'hr-admin',
    'Administration du personnel',
    'HR administration',
    'administration du personnel|gestion du personnel|ressources humaines|contrats de travail|human resources',
  ),
  entry(
    'secretarial',
    'Secrétariat',
    'Secretarial work',
    'secretariat|prise de rendez-vous|classement|archivage|gestion du courrier|filing|secretarial',
  ),
  entry(
    'reception',
    'Accueil',
    'Reception',
    'accueil|standard telephonique|reception|receptionniste|front desk|receptionist',
  ),
  // Sales and customers
  entry(
    'sales',
    'Vente',
    'Sales',
    'vente|ventes|vendeur|vendeuse|commercial|commerciale|negociation|sales|selling',
  ),
  entry(
    'customer',
    'Relation client',
    'Customer service',
    'relation client|relations clients|relation clientele|service client|service clientele|customer service|customer care|clientele',
  ),
  entry(
    'prospecting',
    'Prospection',
    'Prospecting',
    'prospection|prospecter|prospecting|lead generation',
  ),
  entry(
    'mobile-money',
    'Mobile Money',
    'Mobile Money',
    'mobile money|airtel money|orange money|mtn money|momo',
  ),
  entry(
    'digital-marketing',
    'Marketing digital',
    'Digital marketing',
    'marketing digital|digital marketing|reseaux sociaux|community manager|community management|social media|seo',
  ),
  entry(
    'design',
    'Création graphique',
    'Graphic design',
    'photoshop|illustrator|indesign|canva|infographie|infographiste|graphic design|figma',
  ),
  // Computing
  entry('javascript', 'JavaScript', 'JavaScript', 'javascript|js|typescript'),
  entry('react', 'React', 'React', 'react|reactjs|react.js|next.js|nextjs'),
  entry('angular', 'Angular', 'Angular', 'angular|angularjs'),
  entry('vue', 'Vue.js', 'Vue.js', 'vue.js|vuejs|nuxt'),
  entry(
    'node',
    'Node.js',
    'Node.js',
    'node.js|nodejs|node|express.js|nestjs|nest.js',
  ),
  entry('python', 'Python', 'Python', 'python|django|flask|fastapi'),
  entry('java', 'Java', 'Java', 'java|spring boot|spring'),
  entry('php', 'PHP', 'PHP', 'php|laravel|symfony'),
  entry('dotnet', '.NET', '.NET', '.net|c#|asp.net'),
  entry(
    'mobile-dev',
    'Développement mobile',
    'Mobile development',
    'flutter|react native|android|kotlin|swift|developpement mobile',
  ),
  entry(
    'sql',
    'Bases de données',
    'Databases',
    'sql|mysql|postgresql|postgres|oracle|mongodb|base de donnees|bases de donnees|database',
  ),
  entry('docker', 'Docker', 'Docker', 'docker|kubernetes|k8s'),
  entry('cicd', 'CI/CD', 'CI/CD', 'ci/cd|jenkins|gitlab ci|github actions'),
  entry('cloud', 'Cloud', 'Cloud', 'aws|azure|gcp|google cloud|cloud'),
  entry('linux', 'Linux', 'Linux', 'linux|ubuntu|debian|unix'),
  entry('git', 'Git', 'Git', 'git|github|gitlab'),
  entry(
    'ai',
    'Intelligence artificielle',
    'Artificial intelligence',
    'intelligence artificielle|machine learning|deep learning|llm|ia|ai|langchain|rag',
  ),
  entry('api', 'API', 'APIs', 'api|apis|rest|graphql'),
  entry(
    'network',
    'Réseaux informatiques',
    'Computer networks',
    'cisco|ccna|reseaux informatiques|reseau informatique|administration reseau|routeur|tcp/ip|networking|fibre optique|vsat',
  ),
  entry(
    'it-support',
    'Support informatique',
    'IT support',
    'support informatique|maintenance informatique|helpdesk|help desk|support utilisateur|it support|depannage informatique',
  ),
  // Driving and logistics
  entry(
    'licence-b',
    'Permis B',
    'Driving licence B',
    "permis b|permis de conduire|permis categorie b|permis bcd|permis bc|driving licence|driving license|driver's license",
  ),
  entry(
    'licence-heavy',
    'Permis poids lourd',
    'Heavy vehicle licence',
    'permis c|permis d|permis ce|permis bcd|permis bcde|poids lourd|poids lourds|heavy vehicle',
  ),
  entry(
    'forklift',
    'Conduite d’engins',
    'Plant operation',
    "caces|cariste|chariot elevateur|forklift|conduite d'engins|pelle hydraulique|grue",
  ),
  entry(
    'delivery',
    'Livraison',
    'Delivery',
    'livraison|livraisons|livreur|livreuse|delivery|coursier',
  ),
  entry(
    'logistics',
    'Logistique',
    'Logistics',
    'logistique|logistics|supply chain|transit|entrepot|magasinier|warehouse',
  ),
  entry(
    'vehicle-maintenance',
    'Entretien de véhicule',
    'Vehicle maintenance',
    'entretien du vehicule|entretien des vehicules|mecanique automobile|mecanique auto|vidange|vehicle maintenance',
  ),
  // Security and safety
  entry(
    'surveillance',
    'Surveillance',
    'Surveillance',
    "surveillance|videosurveillance|gardiennage|ronde|rondes|controle d'acces|controle des acces|cctv|patrol",
  ),
  entry(
    'fire-safety',
    'Sécurité incendie',
    'Fire safety',
    "securite incendie|ssiap|extincteur|extincteurs|lutte contre l'incendie|fire safety",
  ),
  entry(
    'first-aid',
    'Premiers secours',
    'First aid',
    'premiers secours|secourisme|secouriste|sst|gestes qui sauvent|first aid',
  ),
  entry('hse', 'HSE', 'HSE', 'hse|qhse|hygiene securite|iso 9001|iso 45001'),
  // Cleaning, home, food
  entry(
    'cleaning',
    'Nettoyage',
    'Cleaning',
    "nettoyage|entretien des locaux|entretien des bureaux|agent d'entretien|menage|proprete|cleaning|housekeeping",
  ),
  entry(
    'cleaning-products',
    'Produits d’entretien',
    'Cleaning products',
    "produits d'entretien|produits de nettoyage|desinfection|cleaning products|monobrosse",
  ),
  entry(
    'ironing',
    'Repassage',
    'Ironing',
    'repassage|blanchisserie|lessive|ironing|laundry',
  ),
  entry(
    'cooking',
    'Cuisine',
    'Cooking',
    'cuisine|cuisinier|cuisiniere|preparation des repas|cooking|cook|chef de partie',
  ),
  entry(
    'food-hygiene',
    'Hygiène alimentaire',
    'Food hygiene',
    "haccp|hygiene alimentaire|normes d'hygiene|regles d'hygiene|food safety|food hygiene",
  ),
  entry(
    'table-service',
    'Service en salle',
    'Table service',
    'service en salle|service a table|serveur|serveuse|restauration|waiter|waitress|barman',
  ),
  entry(
    'baking',
    'Pâtisserie',
    'Baking',
    'patisserie|patissier|patissiere|boulangerie|boulanger|baking|pastry',
  ),
  entry(
    'childcare',
    'Garde d’enfants',
    'Childcare',
    "garde d'enfants|garde d'enfant|nounou|nourrice|petite enfance|creche|childcare|babysitting|baby-sitting",
  ),
  entry(
    'care',
    'Soins',
    'Care',
    'soins|soins infirmiers|infirmier|infirmiere|aide-soignant|aide-soignante|nursing|nurse|caregiver',
  ),
  entry(
    'teaching',
    'Enseignement',
    'Teaching',
    'enseignement|enseignant|enseignante|professeur|soutien scolaire|pedagogie|pedagogique|encadreur|teaching|teacher|formateur|formatrice',
  ),
  // Building and technical
  entry(
    'electricity',
    'Électricité',
    'Electrical work',
    'electricite|electricien|electricienne|installation electrique|installations electriques|cablage|electrician|wiring',
  ),
  entry(
    'electrical-permit',
    'Habilitation électrique',
    'Electrical authorisation',
    'habilitation electrique|habilitations electriques',
  ),
  entry(
    'plumbing',
    'Plomberie',
    'Plumbing',
    'plomberie|plombier|sanitaire|sanitaires|tuyauterie|plumbing|plumber',
  ),
  entry(
    'welding',
    'Soudure',
    'Welding',
    'soudure|soudeur|welding|welder|tig|mig',
  ),
  entry(
    'masonry',
    'Maçonnerie',
    'Masonry',
    'maconnerie|macon|beton|coffrage|masonry|mason',
  ),
  entry(
    'painting',
    'Peinture',
    'Painting',
    'peinture|peintre|enduit|painter|painting',
  ),
  entry('tiling', 'Carrelage', 'Tiling', 'carrelage|carreleur|tiling|tiler'),
  entry(
    'carpentry',
    'Menuiserie',
    'Carpentry',
    'menuiserie|menuisier|charpente|carpentry|carpenter',
  ),
  entry(
    'hvac',
    'Climatisation',
    'Air conditioning',
    'climatisation|climatiseur|climatiseurs|frigoriste|froid|hvac|air conditioning',
  ),
  entry(
    'mechanics',
    'Mécanique',
    'Mechanics',
    'mecanique|mecanicien|mecanicienne|mechanic|mechanics',
  ),
  entry(
    'autocad',
    'AutoCAD',
    'AutoCAD',
    'autocad|revit|archicad|solidworks|sketchup',
  ),
  entry(
    'gardening',
    'Jardinage',
    'Gardening',
    'jardinage|jardinier|jardiniere|espaces verts|taille des haies|tonte|gardening|gardener',
  ),
  entry(
    'sewing',
    'Couture',
    'Sewing',
    'couture|couturier|couturiere|retouche|retouches|sewing|tailor',
  ),
  entry(
    'hairdressing',
    'Coiffure',
    'Hairdressing',
    'coiffure|coiffeur|coiffeuse|tresses|barbier|hairdressing|barber',
  ),
  // Law
  entry(
    'business-law',
    'Droit des affaires',
    'Business law',
    'droit des affaires|droit commercial|droit des societes|business law|corporate law',
  ),
  entry(
    'labour-law',
    'Droit du travail',
    'Labour law',
    'droit du travail|droit social|labour law|labor law|employment law',
  ),
  entry(
    'criminal-law',
    'Droit pénal',
    'Criminal law',
    'droit penal|penal|penale|criminal law',
  ),
  entry(
    'contracts',
    'Rédaction de contrats',
    'Contract drafting',
    'redaction de contrats|redaction des contrats|contrats commerciaux|contract drafting',
  ),
  // Languages
  entry('french', 'Français', 'French', 'francais|francaise|french'),
  entry('english', 'Anglais', 'English', 'anglais|anglaise|english'),
  entry('spanish', 'Espagnol', 'Spanish', 'espagnol|spanish'),
  entry('portuguese', 'Portugais', 'Portuguese', 'portugais|portuguese'),
  entry('arabic', 'Arabe', 'Arabic', 'arabe|arabic'),
  entry('chinese', 'Chinois', 'Chinese', 'chinois|mandarin|chinese'),
  entry('lingala', 'Lingala', 'Lingala', 'lingala'),
  entry('kituba', 'Kituba', 'Kituba', 'kituba|munukutuba|kikongo'),
  entry('swahili', 'Swahili', 'Swahili', 'swahili|kiswahili'),
];

/**
 * Titles that name the same work. An offer's title and trade pick its groups;
 * a CV that names the work any of these ways is in the trade.
 */
export const TRADES: string[][] = [
  'comptable|comptabilite|aide-comptable|accountant|accounting|finance|financier|financiere|tresorier|tresoriere|audit|auditeur',
  'secretaire|secretariat|assistant administratif|assistante administrative|assistant de direction|assistante de direction|administratif|administrative|office manager',
  'ressources humaines|rh|drh|recruteur|recruteuse|charge de recrutement|chargee de recrutement|human resources|hr',
  'juriste|avocat|avocate|juridique|droit|legal|lawyer',
  'developpeur|developpeuse|programmeur|informaticien|informaticienne|fullstack|full stack|full-stack|frontend|backend|ingenieur logiciel|genie logiciel|software|developer',
  'devops|dev ops|sre|site reliability|cloud engineer|ingenieur cloud|administrateur systeme|administrateur systemes|sysadmin|platform engineer',
  'technicien informatique|maintenance informatique|administrateur systeme|administrateur reseau|reseaux|telecom|telecoms|telecommunications|helpdesk',
  'chef de projet|gestion de projet|pmo|project manager|coordinateur de projet|coordinatrice de projet',
  'commercial|commerciale|vendeur|vendeuse|vente|ventes|caissier|caissiere|gestionnaire de compte|gestionnaire de comptes|charge de clientele|chargee de clientele|sales|merchandising',
  'chauffeur|chauffeuse|conducteur|conductrice|livreur|livreuse|livraison|coursier|taximan|driver|moto-taxi',
  'agent de securite|agent de surete|gardien|gardienne|gardiennage|vigile|surveillance|security guard|security officer',
  "agent d'entretien|agente d'entretien|nettoyage|menage|femme de menage|menagere|technicien de surface|technicienne de surface|proprete|cleaner|housekeeper|housekeeping|house helper",
  'cuisinier|cuisiniere|aide-cuisinier|aide-cuisiniere|commis de cuisine|cuisine|chef de partie|traiteur|cook',
  "serveur|serveuse|barman|barmaid|restauration|maitre d'hotel|waiter|waitress",
  'patissier|patissiere|patisserie|boulanger|boulangere|boulangerie|baker',
  "hotesse|hote d'accueil|accueil|receptionniste|standardiste|receptionist|protocole",
  'jardinier|jardiniere|jardinage|paysagiste|espaces verts|maraichage|agriculture|agricole|agronome|gardener',
  'electricien|electricienne|electricite|electrotechnicien|electrotechnique|electrician',
  'plombier|plomberie|plumber',
  'peintre|peinture|painter',
  'macon|maconnerie|genie civil|chef de chantier|conducteur de travaux|btp|mason',
  'carreleur|carrelage|tiler',
  'menuisier|menuiserie|charpentier|charpente|ebeniste|carpenter',
  'soudeur|soudure|ferronnier|ferronnerie|chaudronnier|welder',
  'mecanicien|mecanicienne|mecanique|garagiste|mechanic',
  'frigoriste|climatisation|froid|hvac',
  "nounou|nourrice|garde d'enfants|baby-sitter|babysitter|auxiliaire de puericulture|creche|nanny",
  'infirmier|infirmiere|aide-soignant|aide-soignante|soins|sante|nurse|garde-malade',
  'enseignant|enseignante|professeur|encadreur|repetiteur|formateur|formatrice|cours particuliers|soutien scolaire|instituteur|institutrice|teacher|tutor',
  'coiffeur|coiffeuse|coiffure|barbier|estheticienne|esthetique|hairdresser|barber',
  'couturier|couturiere|couture|tailleur|styliste|tailor',
  'magasinier|logisticien|logisticienne|logistique|manutentionnaire|manutention|entrepot|cariste|logistics|warehouse|preparateur de commandes',
  'graphiste|infographe|infographiste|photographe|designer|community manager|marketing|communication',
].map((t) => t.split('|'));

/** Towns a CV may name instead of the offer's: another place, not an unknown one. */
export const CITIES: string[] =
  'brazzaville|pointe-noire|dolisie|nkayi|ouesso|oyo|owando|impfondo|kinshasa|lubumbashi|goma|bukavu|kisangani|matadi|kolwezi|mbuji-mayi|libreville|port-gentil|franceville|douala|yaounde|bafoussam|garoua|bangui|ndjamena|malabo|bata|luanda|abidjan|bouake|dakar|thies|bamako|ouagadougou|cotonou|porto-novo|lome|niamey|conakry|casablanca|rabat|tunis|paris|lyon|marseille|bruxelles|montreal'.split(
    '|',
  );
