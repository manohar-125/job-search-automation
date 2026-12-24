export interface CandidateConfig {
  name: string;
  portfolio: string;
  projects: string[];
  experience_years: {
    min: number;
    max: number;
  };
}

export interface RelocationSponsorshipConfig {
  accept_onsite_with_sponsorship: boolean;
  keywords: string[];
}

export interface PreferencesConfig {
  roles: string[];
  must_have_any: string[];
  nice_to_have: string[];
  exclude_keywords: string[];
  locations: string[];
  relocation_sponsorship?: RelocationSponsorshipConfig;
  salary_expectation_inr: {
    min_lpa: number;
    currency: string;
    show_in_email: boolean;
  };
  min_match_score: number;
}

export interface AtsBoardsConfig {
  greenhouse: string[];
  lever: string[];
  ashby: string[];
}

export interface OutreachConfig {
  max_drafts_per_day: number;
  follow_up_after_days: number;
  tone: string;
}

export interface Config {
  candidate: CandidateConfig;
  preferences: PreferencesConfig;
  ats_boards: AtsBoardsConfig;
  outreach: OutreachConfig;
}

export type JobSource =
  | "remotive"
  | "arbeitnow"
  | "weworkremotely"
  | "greenhouse"
  | "lever"
  | "ashby"
  | "google_cse_linkedin"
  | "google_cse_ats";

export interface RawJob {
  company: string;
  role: string;
  description: string;
  jobLink: string;
  location: string;
  source: JobSource;
  postedAt?: string;
}

export interface ScoredJob extends RawJob {
  score: number;
  experienceRequired: string;
  matchedSkills: string[];
  missingSkills: string[];
  salaryDetected: string;
  visaSponsorship: boolean;
  reason: string;
  draftSubject: string;
  draftBody: string;
  isMockScore?: boolean;
}

export interface RecruiterInfo {
  recruiterName: string;
  recruiterProfile: string;
  recruiterEmail: string;
}

export interface JobPayload {
  dateFound: string;
  company: string;
  role: string;
  description: string;
  jobLink: string;
  location: string;
  experienceRequired: string;
  skillsMatch: string;
  recruiterName: string;
  recruiterProfile: string;
  recruiterEmail: string;
  followUpDate: string;
  notes: string;
  draftSubject: string;
  draftBody: string;
}

export interface GetExistingLinksResponse {
  ok: boolean;
  links?: string[];
  error?: string;
}

export interface AddJobsResponse {
  ok: boolean;
  added?: number;
  draftsCreated?: number;
  error?: string;
}
