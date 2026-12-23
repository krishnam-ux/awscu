import type { ChallengeTheme, SchedulePhase } from '@/types/innovationChallenge';

/**
 * PUBLIC-SAFE EVENT CONFIGURATION
 * IMPORTANT: Never place fee rules, pricing amounts, college domain allowlists,
 * or internal payment classification rules in this file.
 */

export const IC27_EVENT_META = {
  slug: 'innovation-challenge-2027',
  shortCode: 'BFT27',
  brandName: 'HACKNOVA 2027',
  badgeLabel: '2-DAY ONLINE HACKATHON',
  title: 'HACKNOVA 2027',
  fullTitle: 'HACKNOVA 2027 — 2-Day Online Innovation Hackathon',
  tagline: 'Innovate. Build. Present. Inspire.',
  organizer: 'AWS Student Builder Group, Chandigarh University, Uttar Pradesh, Lucknow Campus',
  organizerShort: 'AWS SBG · CU-UP',
  description:
    'A 48-hour online innovation hackathon where college students collaborate in teams of 2–3 to build impactful technology solutions using AI, cloud computing, web, mobile, and modern engineering.',
  durationLabel: '48 Hours',
  modeLabel: '2-Day Online',
  teamSizeLabel: 'Teams of 2–3',
  audienceLabel: 'All Colleges & Cross-College',
  standardFeeInr: 200,
  defaultCouponCode: 'BUILD50',
  defaultCouponDiscountInr: 50,
  discountedFeeInr: 150,
  registrationFeeLabel: '₹200 / Team',
  registrationFeeNote: 'Standard fee: ₹200 per team (use BUILD50 for ₹50 off → ₹150 per team)',
  prizeHeadline: 'REWARDS WORTH APPROXIMATELY ₹28,000',
  prizeSubline: 'Winning teams receive rewards & winner certificates. Eligible participants receive participation certificates.',
  minTeamSize: 2,
  maxTeamSize: 3,
  teamSize: 3,
  defaultPptMaxFileSizeMb: 15,
} as const;

export const IC27_TWO_ROUND_STRUCTURE = [
  {
    id: 'round-1',
    roundNumber: '01',
    label: 'ROUND 01',
    title: 'PPT Submission',
    subtitle: 'Open to all registered teams',
    description:
      'Every confirmed team submits a structured presentation deck explaining the problem, proposed solution, innovation, technology stack, implementation approach, and expected impact.',
    requirements: [
      'Problem Statement',
      'Proposed Solution',
      'Innovation and Uniqueness',
      'Technology Stack',
      'Implementation Approach',
      'Expected Impact',
    ],
    formatsLabel: 'Accepted Formats: PPT · PPTX · PDF',
  },
  {
    id: 'round-2',
    roundNumber: '02',
    label: 'ROUND 02',
    title: 'Final Round',
    subtitle: 'Shortlisted teams only',
    description:
      'Only teams shortlisted from Round 01 advance to the Final Round to present their proposed solution directly to the evaluation panel.',
    requirements: [
      'Qualification via Round 01 shortlist',
      'Live presentation to evaluation panel',
      'Technical walkthrough and Q&A',
      'Dates & durations configured officially',
    ],
    formatsLabel: 'Advancement: Evaluation-Based Shortlist',
  },
] as const;

export const IC27_ABOUT_COPY = {
  title: 'Build something that earns its place in the real world.',
  paragraphs: [
    'HACKNOVA 2027 is a 2-day online innovation hackathon organized by AWS Student Builder Group, Chandigarh University, Uttar Pradesh, Lucknow Campus. Students collaborate for 48 hours to engineer practical solutions across AI, cloud computing, web, mobile, and modern stacks.',
    'Teams of two or three (cross-college teams welcome) submit one complete project in Round 01 — presentation deck, GitHub repository, and working prototype — to compete for a live Final Round presentation on Google Meet.',
  ],
} as const;

/**
 * FINAL SIX CHALLENGE THEMES (Authoritative)
 */
export const IC27_CHALLENGE_THEMES: ChallengeTheme[] = [
  {
    id: 'ai-automation',
    code: '01',
    name: 'AI and Intelligent Automation',
    shortTitle: 'AI & Automation',
    description: 'AI-powered applications, smart assistants and automation.',
    focusAreas: ['Smart Assistants', 'Applied AI', 'Workflow Automation', 'Decision Support'],
    imagePath: '/images/ic27/themes/ai-automation.jpg',
    imageAlt: 'Software engineer reviewing neural automation workflows on a dark workstation monitor',
    accentHex: '#E64A19',
  },
  {
    id: 'healthcare-wellness',
    code: '02',
    name: 'Healthcare and Wellness',
    shortTitle: 'Healthcare',
    description: 'Healthcare accessibility, patient care and wellness solutions.',
    focusAreas: ['Accessibility', 'Patient Care', 'Telehealth', 'Preventive Wellness'],
    imagePath: '/images/ic27/themes/healthcare-wellness.jpg',
    imageAlt: 'Modern medical technology workspace with clean diagnostic display and warm ambient light',
    accentHex: '#2E7D6F',
  },
  {
    id: 'education-innovation',
    code: '03',
    name: 'Education and Student Innovation',
    shortTitle: 'Education',
    description: 'Smart learning, student productivity and educational platforms.',
    focusAreas: ['Smart Learning', 'Student Productivity', 'Campus Platforms', 'Accessibility'],
    imagePath: '/images/ic27/themes/education-innovation.jpg',
    imageAlt: 'University students collaborating around laptops and notebooks in a warm modern study studio',
    accentHex: '#D97706',
  },
  {
    id: 'smart-cities-sustainability',
    code: '04',
    name: 'Smart Cities and Sustainability',
    shortTitle: 'Smart Cities',
    description: 'Traffic management, waste management and environmental solutions.',
    focusAreas: ['Traffic Systems', 'Waste Management', 'Clean Energy', 'Urban Data'],
    imagePath: '/images/ic27/themes/smart-cities-sustainability.jpg',
    imageAlt: 'Architectural aerial view of sustainable urban transit corridors illuminated at dusk',
    accentHex: '#3B6E4C',
  },
  {
    id: 'cybersecurity-safety',
    code: '05',
    name: 'Cybersecurity and Digital Safety',
    shortTitle: 'Cybersecurity',
    description: 'Online fraud prevention, data privacy and digital security.',
    focusAreas: ['Fraud Prevention', 'Data Privacy', 'Threat Defense', 'Identity Safety'],
    imagePath: '/images/ic27/themes/cybersecurity-safety.jpg',
    imageAlt: 'Close-up editorial photograph of a security engineering terminal and server hardware in moody light',
    accentHex: '#B91C1C',
  },
  {
    id: 'fintech-digital',
    code: '06',
    name: 'FinTech and Digital Innovation',
    shortTitle: 'FinTech',
    description: 'Digital payments, financial management and financial inclusion.',
    focusAreas: ['Digital Payments', 'Personal Finance', 'Inclusion', 'Risk & Trust'],
    imagePath: '/images/ic27/themes/fintech-digital.jpg',
    imageAlt: 'Editorial overhead photograph of a contactless payment smartphone and minimal dark desk workspace',
    accentHex: '#C2410C',
  },
];

/**
 * Backward-compatibility mapping for legacy records created under provisional theme IDs.
 */
const LEGACY_THEME_FALLBACK: Record<string, string> = {
  'ai-ml': 'ai-automation',
  'web-development': 'education-innovation',
  'app-development': 'education-innovation',
  'cloud-devops': 'smart-cities-sustainability',
  'cybersecurity': 'cybersecurity-safety',
  'open-innovation': 'fintech-digital',
};

export const IC27_DEFAULT_SCHEDULE_PHASES: SchedulePhase[] = [
  {
    id: 'registration',
    stepNumber: '01',
    title: 'Registration',
    subtitle: 'Teams of 2–3 · Cross-College Allowed',
    description: 'Register your team, verify each participant email via OTP, and receive your unique team registration ID.',
    timingLabel: 'To Be Announced',
  },
  {
    id: 'kickoff',
    stepNumber: '02',
    title: 'Hackathon Commencement',
    subtitle: 'Opening Orientation',
    description: 'Kick-off briefing covering rules, theme expectations, and submission portal workflow.',
    timingLabel: 'Day 1',
  },
  {
    id: 'development',
    stepNumber: '03',
    title: 'Project Development',
    subtitle: 'Focused Engineering Sprint',
    description: 'Collaborate remotely for 48 hours to architect, build, and test your working prototype.',
    timingLabel: '48 Hours',
  },
  {
    id: 'submission',
    stepNumber: '04',
    title: 'Final Project Submission',
    subtitle: 'PPT · GitHub · Working Prototype',
    description: 'Submit your deck (PPT/PPTX/PDF), source repository with README, and optional live demo URL.',
    timingLabel: 'Day 2',
  },
  {
    id: 'evaluation',
    stepNumber: '05',
    title: 'Initial Evaluation',
    subtitle: 'Round 01 Review',
    description: 'All submitted projects are scored against the weighted judging rubric by evaluators.',
    timingLabel: 'After Submission',
  },
  {
    id: 'shortlisting',
    stepNumber: '06',
    title: 'Shortlisting Announcement',
    subtitle: 'Approx. 10–15 Teams',
    description: 'Shortlisted teams advancing to Round 02 are notified directly through official email.',
    timingLabel: 'Through Email',
  },
  {
    id: 'final-presentation',
    stepNumber: '07',
    title: 'Final Presentation',
    subtitle: 'Round 02 — Live Jury Panel',
    description: 'Qualified teams present and demonstrate their solution live to judges over Google Meet.',
    timingLabel: 'Google Meet',
  },
  {
    id: 'winners',
    stepNumber: '08',
    title: 'Winner Announcement',
    subtitle: 'Rewards & Certificates',
    description: 'Final results, winning teams, and certificate distribution are published officially.',
    timingLabel: 'To Be Announced',
  },
];

export const IC27_WHY_PARTICIPATE = [
  {
    index: '01',
    title: 'Real problem statements',
    description: 'Six grounded domains built around healthcare, education, urban sustainability, digital safety, finance, and intelligent automation.',
  },
  {
    index: '02',
    title: 'Structured two-round format',
    description: 'Pitch your technical blueprint clearly in Round 01 before taking shortlisted work in front of the Final Round evaluation panel.',
  },
  {
    index: '03',
    title: 'Focused teams of two or three',
    description: 'Small squads mean every member contributes directly to research, architecture, implementation, and storytelling.',
  },
  {
    index: '04',
    title: 'Portfolio-ready delivery',
    description: 'Leave with a crisp presentation deck, documented architecture, and working prototype you can stand behind anywhere.',
  },
];

export const IC27_HOW_IT_WORKS = [
  {
    step: '01',
    title: 'Form a team of 2 or 3',
    description: 'Choose either 2 or 3 college students and assign one Team Leader as your primary contact.',
  },
  {
    step: '02',
    title: 'Select one theme & verify OTP',
    description: 'Pick one of the six final challenge themes and verify each actual participant email using a 6-digit OTP.',
  },
  {
    step: '03',
    title: 'Submit Round 01 deck',
    description: 'Upload your PPT, PPTX, or PDF deck through the registration portal with your Registration ID.',
  },
  {
    step: '04',
    title: 'Present in the Final Round',
    description: 'Shortlisted teams advance to Round 02 to present their proposed solution to the evaluation panel.',
  },
];

export const IC27_AWS_BUILD_SECTION = {
  title: 'BUILD WITH AWS',
  paragraphs: [
    'At HACKNOVA 2027, we encourage participants to explore the AWS ecosystem and integrate cloud technologies into their innovative solutions.',
    'Every participating team must incorporate at least one AWS service into its project and demonstrate how that service contributes to the proposed solution.',
    'Choose the AWS services that best match your project\'s requirements. Focus on practical implementation, creativity and meaningful use of cloud technology.',
  ],
  costAndSecurityNotes: [
    'Teams are not required to purchase AWS credits or paid subscriptions. AWS Free Tier and eligible student learning resources are encouraged.',
    'Participants are responsible for monitoring their own AWS account usage and any possible charges.',
    'Never share AWS secret access keys, passwords, private tokens, or account credentials in GitHub repos, PPTs, screenshots, or submissions.',
    'Follow IAM least-privilege access and submit only architecture diagrams and sanitized screenshots as evidence.',
  ],
} as const;

export const IC27_SUGGESTED_AWS_SERVICES = [
  { name: 'Amazon EC2', category: 'Compute', description: 'Application hosting and computing.' },
  { name: 'Amazon S3', category: 'Storage', description: 'File and object storage.' },
  { name: 'AWS Lambda', category: 'Serverless', description: 'Serverless functions.' },
  { name: 'Amazon DynamoDB', category: 'Database', description: 'NoSQL database.' },
  { name: 'Amazon RDS', category: 'Database', description: 'Relational database.' },
  { name: 'Amazon API Gateway', category: 'API', description: 'API management.' },
  { name: 'Amazon Bedrock', category: 'GenAI', description: 'Generative AI applications.' },
  { name: 'Amazon SageMaker', category: 'ML', description: 'Machine learning solutions.' },
  { name: 'Amazon Rekognition', category: 'Vision', description: 'Image and video analysis.' },
  { name: 'Amazon Textract', category: 'Documents', description: 'Document data extraction.' },
  { name: 'Amazon Comprehend', category: 'NLP', description: 'Natural language processing.' },
  { name: 'Amazon SNS', category: 'Messaging', description: 'Notifications.' },
  { name: 'Amazon SQS', category: 'Messaging', description: 'Message queues.' },
  { name: 'Amazon CloudFront', category: 'Delivery', description: 'Content delivery.' },
  { name: 'Amazon Cognito', category: 'Auth', description: 'Authentication.' },
  { name: 'Amazon CloudWatch', category: 'Observability', description: 'Monitoring and logging.' },
] as const;

export const IC27_ELIGIBILITY_RULES = [
  'Open to students currently enrolled in colleges and universities.',
  'Teams must consist of 2 or 3 participants — no solo entries.',
  'Fully online participation across both rounds.',
  'One member must be designated as the Team Leader.',
  'Every actual participant must provide their own email address and complete OTP verification.',
  'Each team selects exactly one of the six final challenge themes.',
  'Mandatory AWS Integration: every team must genuinely integrate at least ONE AWS service into its project (listing AWS without real integration does not qualify).',
  'Only teams shortlisted from Round 01 (PPT Submission) qualify for Round 02 (Final Round).',
  'Never share AWS secret keys or credentials in repositories, decks, or screenshots.',
  'Duplicate team registrations and reused participant emails are automatically blocked.',
];

export const IC27_SUBMISSION_GUIDELINES = [
  {
    title: 'A. Project Presentation',
    description: 'Upload PPT, PPTX, or PDF covering title, theme, problem statement, proposed solution, AWS integration details, tech stack, key features, screenshots/demo, and future scope.',
  },
  {
    title: 'B. GitHub Repository',
    description: 'Link your source code repository complete with README documenting AWS integration, project description, technologies/dependencies, and setup instructions (zero credentials).',
  },
  {
    title: 'C. Working Prototype',
    description: 'Deliver a working implementation or demonstrable prototype. Include an optional accessible live deployment link.',
  },
  {
    title: 'D. Mandatory AWS Integration Proof',
    description: 'Select AWS services used, describe each service\'s purpose, explain the integration, and upload an architecture diagram plus sanitized integration evidence (screenshot/PDF).',
  },
];

export const IC27_JUDGING_WEIGHTS = {
  innovation: 25,
  technical: 25,
  impact: 20,
  presentation: 20,
  documentation: 10,
} as const;

export const IC27_EVALUATION_CRITERIA = [
  { key: 'innovation' as const, label: 'Innovation & Creativity', weight: '25%', weightNum: 25, description: 'Originality of the problem framing and creativity of the proposed solution.' },
  { key: 'technical' as const, label: 'Technical Implementation', weight: '25%', weightNum: 25, description: 'Engineering depth, genuine AWS service integration, architecture quality, and working prototype execution (no marks merely for listing AWS).' },
  { key: 'impact' as const, label: 'Problem Solving & Practical Impact', weight: '20%', weightNum: 20, description: 'Measurable usefulness and relevance to real users, students, or communities.' },
  { key: 'presentation' as const, label: 'Presentation & Demonstration', weight: '20%', weightNum: 20, description: 'Clarity of the Round 01 deck and effectiveness of the live Round 02 demonstration.' },
  { key: 'documentation' as const, label: 'GitHub Repository & Documentation', weight: '10%', weightNum: 10, description: 'Code organization, README quality, documented AWS architecture/integration, dependencies, and setup instructions.' },
];

export const IC27_FAQS = [
  {
    question: 'What is the allowed team size?',
    answer:
      'Every team must have either 2 or 3 participants, including one designated Team Leader. Solo entries and teams larger than 3 are not eligible.',
  },
  {
    question: 'What are the six final challenge themes?',
    answer:
      'AI and Intelligent Automation, Healthcare and Wellness, Education and Student Innovation, Smart Cities and Sustainability, Cybersecurity and Digital Safety, and FinTech and Digital Innovation. Each team selects exactly one theme.',
  },
  {
    question: 'How does the two-round format work?',
    answer:
      'All confirmed teams participate in Round 01 by submitting a PPT, PPTX, or PDF presentation. Only teams shortlisted from Round 01 advance to Round 02 (Final Round) to present their solution to the evaluation panel.',
  },
  {
    question: 'What should our Round 01 PPT cover?',
    answer:
      'Problem Statement, Proposed Solution, Innovation and Uniqueness, Technology Stack, Implementation Approach, and Expected Impact.',
  },
  {
    question: 'Do all team members have to verify their email?',
    answer:
      'Yes. Both members of a 2-member team — or all three members of a 3-member team — must independently verify their email using a unique 6-digit OTP before finalizing registration.',
  },
  {
    question: 'What is the registration fee and coupon code?',
    answer:
      'The standard registration fee is ₹200 per team (whether you have 2 or 3 members — never per participant). Apply coupon code BUILD50 at checkout for a flat ₹50 team discount, reducing your total to ₹150 per team.',
  },
  {
    question: 'Are cross-college teams allowed?',
    answer:
      'Yes. Students from any college or university may form teams of 2 or 3 members, including cross-college teams.',
  },
  {
    question: 'What should our final project submission include?',
    answer:
      'One submission per team containing: (A) PPT/PPTX/PDF presentation deck (with AWS integration details), (B) GitHub repository with README and setup instructions, (C) a working prototype with optional live demo URL, and (D) mandatory AWS Integration details (services used, purpose of each, explanation, architecture diagram, and sanitized evidence).',
  },
  {
    question: 'Is AWS integration mandatory for our hackathon project?',
    answer:
      'Yes. Every participating team must genuinely integrate at least ONE AWS service into its project functionality, architecture, hosting, data processing, or security. Simply mentioning AWS in the PPT or README does not qualify. AWS Free Tier and eligible student learning resources are encouraged; never share AWS credentials or secret keys.',
  },
  {
    question: 'What are the rewards and certificates for HACKNOVA 2027?',
    answer:
      'Rewards are worth approximately ₹28,000. Winning teams receive rewards and winner certificates, and eligible participants completing hackathon requirements receive participation certificates.',
  },
];

export const IC27_ACADEMIC_YEARS = [
  '1st Year',
  '2nd Year',
  '3rd Year',
  '4th Year',
  '5th Year',
  'Postgraduate',
] as const;

export const IC27_THEME_MAP = new Map<string, ChallengeTheme>(
  IC27_CHALLENGE_THEMES.map((t) => [t.id, t])
);

export function getThemeById(id: string): ChallengeTheme | undefined {
  const direct = IC27_THEME_MAP.get(id);
  if (direct) return direct;
  const mappedLegacy = LEGACY_THEME_FALLBACK[id];
  return mappedLegacy ? IC27_THEME_MAP.get(mappedLegacy) : undefined;
}

export function isValidThemeId(id: string): boolean {
  return IC27_THEME_MAP.has(id);
}

export function resolveCanonicalThemeId(id: string): ChallengeTheme['id'] | null {
  if (IC27_THEME_MAP.has(id)) return id as ChallengeTheme['id'];
  const mapped = LEGACY_THEME_FALLBACK[id];
  return mapped ? (mapped as ChallengeTheme['id']) : null;
}
