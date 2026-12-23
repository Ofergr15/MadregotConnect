# Face recognition in run photos: what the law and the platforms require

Date: 2026-12-19. Research summary only: no code, configuration or data was changed.

> **This is not legal advice.** It is a research summary of public sources (listed at the end, read 2026-12-18/19), written so the owner and a lawyer start from the same list. Where sources disagree, or the answer depends on facts about the club, the item says so and points to a lawyer question. A lawyer who knows Israeli privacy law has to confirm it before anything that processes faces is built or launched.

Companion to the design doc [`docs/reviews/face-recognition-2026-12-15.md`](reviews/face-recognition-2026-12-15.md) (options A to G, requirements R1 to R10, phases 0 to 5, and 8 questions for a lawyer). This file doesn't repeat the design; it lists the legal and platform requirements and maps each one to a phase of that design.

## Summary for Ofer

1. **Face fingerprints are "information of special sensitivity" under Israel's Privacy Protection Law** since Amendment 13 (in force 14 August 2025): "a biometric identifier used or intended to be used to identify the person or to verify his or her identity via computer." Face search (design option D) falls squarely in it.
2. **The legal basis is consent, and it has to be real:** informed, separate from the terms of use, active (a tap on "I agree", not a pre-ticked box), not a condition for using the app, recorded, and possible to withdraw. The Privacy Protection Authority (PPA) set this out in a position paper on 25 February 2026, and Apple's guideline 5.1.1 says the same for the App Store.
3. **Adding biometrics puts the database at the "medium" level of the Data Security Regulations 2017.** That brings written duties: a database definition document, a security procedure, access logs kept 24 months, an independent audit every 24 months, staff training every 2 years, a written agreement with AWS, and an immediate report to the PPA after a severe incident.
4. **Registration and a privacy officer are probably not required at club scale** (registration now covers public bodies and data brokers; the PPA notification duty starts above 100,000 people). A lawyer should confirm this for the club's legal form.
5. **AWS has its own contract terms for biometrics:** the club must give notice and get consent on AWS's behalf too, prove it on request, and tell AWS to delete data when the law requires. Sending the data to an EU region is allowed from Israel, with a written undertaking from the recipient.
6. **What can go ahead now, without a lawyer:** phase 0 (switch the current version off and purge it) and design option B (albums from the sessions a member ran). **What waits:** everything in option D, phases 1 to 5. Option C (face boxes drawn on the member's own device) can be built, and launched after the lawyer answers whether on-device detection is biometric processing.
7. **Getting it wrong costs real money:** PPA fines under Amendment 13 can be calculated per person in the database, and courts can award damages without proof of harm. The lawyer's fee is small next to that.

## How to read the checklist

Each item says what is required, where it comes from, who does it, and which phase of the design it belongs to.

- **Who:** **Ofer** (owner decisions, accounts, contracts), **Lawyer** (an answer only a lawyer can give), **Code** (a PR in this repo).
- **Phase:** the phases in the design doc. 0 = switch off and purge, 1 = foundation (switch, flag, consent records, tables), 2 = opt-in and selfie, 3 = matching, 4 = erase, 5 = disclosure and pilot. "Before 1" means it has to be settled before phase 1 starts.

## Checklist

### A. Before anything is built

| # | Requirement | Source | Who | Phase |
|---|---|---|---|---|
| A1 | Decide who legally controls the database (the club as an association or company, or Ofer personally). Every duty below falls on that person or body. | PPL "database owner" duties; Data Security Regs, Reg. 1 (a database managed by an individual is treated differently) | Ofer + Lawyer | Before 1 |
| A2 | Get a lawyer's review of the design doc and this checklist, with the design doc's 8 questions plus the extra questions below. | PPL as amended by Amendment 13; PPA enforcement focus on biometrics in 2026 | Ofer + Lawyer | Before 1 |
| A3 | Write down why face search is needed and why the no-biometric options (B and C) aren't enough. The PPA's biometric guidance asks for less invasive alternatives to be weighed first. | PPA guidance on biometric systems (employment, 2024), principles applied by analogy; PPL purpose limitation | Ofer | Before 1 |
| A4 | Recommended: a short privacy impact assessment of option D, kept with the decision. Not confirmed as mandatory for a club; the lawyer can say. | PPA guidance (good practice) | Ofer + Lawyer | Before 1 |
| A5 | Confirm whether registration with the PPA, notification to the PPA, or a privacy protection officer (DPO) is required. Research says probably none of the three: registration now covers public bodies and data brokers with over 10,000 people, notification covers sensitive data on over 100,000 people, and a DPO is required for public bodies, brokers, large-scale monitoring, or a main business of processing sensitive data at scale. | PPL §8A, §17B1 (Amendment 13) | Lawyer | Before 1 |

### B. Consent and notice

| # | Requirement | Source | Who | Phase |
|---|---|---|---|---|
| B1 | Consent is the legal basis for storing an opted-in member's face fingerprint. No processing for recognition without it. | PPL §1, §2 (special sensitivity), §8; design R1 | Code | 2 |
| B2 | Consent is **freely given**: face search is never a condition for signing up, using the app or any paid feature, and refusing changes nothing else. No prompt is forced at sign-in. | PPA consent position paper (25 Feb 2026); Apple 5.1.1(ii) and 5.1.1(v) | Code | 2 |
| B3 | Consent is **active and separate**: its own screen and its own "I agree", not inside the terms of use or privacy policy, never pre-ticked. | PPA consent position paper; Chambers on bundled consent (*Aviv v Meta*, 2025) | Code | 2 |
| B4 | Consent is **informed**. The notice (Hebrew and English) says, in plain words: that it is optional and what happens if they refuse; the purpose (finding their own photos); what is collected (one selfie turned into a face fingerprint at AWS); who the controller is; who processes it (AWS, named as the club's service provider) and where (EU region); that other people's faces in photos are checked once and discarded; how long it is kept; who sees results (only them); their rights to see and correct their data; and how to withdraw. Vague words like "including" don't count. | PPL §11 (duty to inform); PPA consent position paper; AWS Biometric Notice and Consent Terms | Code + Lawyer (wording) | 2 |
| B5 | The notice has a version, and a change of purpose or provider asks for consent again. | PPA consent position paper (renew when purposes change) | Code | 2 |
| B6 | A consent record is kept for each member: who, when, which notice version, from which app. It can be shown to the PPA or AWS. | PPA consent position paper (keep records); AWS terms (verification on request); design R1 | Code | 1, 2 |
| B7 | Withdrawal is easy and in the app, and withdrawal deletes the member's face data everywhere (see D). | PPA consent position paper (recognises withdrawal); Apple 5.1.1(ii); design R5 | Code | 2, 4 |
| B8 | Consent is obtained on AWS's behalf as well as the club's, as AWS's terms require. | AWS Biometric Notice and Consent Terms | Code + Lawyer (wording) | 2 |

### C. People who didn't opt in, and minors

| # | Requirement | Source | Who | Phase |
|---|---|---|---|---|
| C1 | Faces of people who haven't opted in are never stored, cropped, clustered or named; they are checked once and discarded. | PPL purpose limitation; design R2 | Code | 3 |
| C2 | Decide whether that one check is processing of the bystanders' biometric data, and whether they need notice, for example a line where club photos are taken or published. | Open point in the law; design lawyer question 2 | Lawyer, then Ofer | Before 3 |
| C3 | Nobody under 18, and no member of the youth program, can opt in or be matched, checked on the server. Israeli law has no special age of consent for privacy; a minor's legal acts generally need a guardian. Excluding minors altogether is the simple route. | Legal Capacity and Guardianship Law 1962 (general rule); PPA draft age-assurance guidance (2026) treats minors as high risk; Apple 5.1.4; design R4 | Code + Lawyer (confirm) | 2, 3 |
| C4 | A minor who appears in a photo is a bystander under C1: never stored or matched. | Design R2, R4 | Code | 3 |

### D. Keeping, deleting and member rights

| # | Requirement | Source | Who | Phase |
|---|---|---|---|---|
| D1 | Keep face data only as long as the purpose needs it: until the member withdraws or leaves. Decide whether an inactive member's face data is deleted after a set time. | PPA biometric guidance ("retained only as long as necessary"); Data Security Regs Reg. 2(c) (yearly check that stored data doesn't exceed the purpose) | Ofer + Lawyer | 4 |
| D2 | Withdrawal, account deletion and admin purge delete the face fingerprint at AWS, any waiting selfie, and every match; the delete reports failure rather than success if any part fails. | Design R5; AWS terms (instruct AWS to delete when required by law); Apple 5.1.1(v) (account deletion in the app) | Code | 4 |
| D3 | A member can see what face data and matches are held about them and have it corrected or deleted. | PPL §13 (access), §14 (correction) | Code | 4 |
| D4 | No face images are stored; the selfie is deleted once verified. | Data minimisation (PPL, Apple 5.1.1(iii)); design R6 | Code | 2 |
| D5 | Face data and matches are used only for the member's own "My photos", never for marketing, profiling or analytics. | Apple 5.1.2(vi) (facial mapping data); PPL purpose limitation | Code | 3 |

### E. Security (Data Security Regulations 2017)

A database with biometric data is listed in the regulations' First Schedule, so it is at least at the **medium** level (Reg. 1). The high level adds duties only above 100,000 people or 100 users with access, so it shouldn't apply at club scale. The lawyer should confirm the level, and whether the app's database already sits at medium for other reasons.

| # | Requirement | Source | Who | Phase |
|---|---|---|---|---|
| E1 | A database definition document: what is held, why, where, who has access, and the transfers abroad. Reviewed every year (by 31 December). | Data Security Regs Reg. 2 | Ofer (Code can draft) | Before 1 |
| E2 | A written security procedure covering access, monitoring, audits, backup and development; reviewed every year. | Reg. 4 | Ofer (Code can draft) | Before 1 |
| E3 | Access limited to each role, revoked at once when a role ends; face tables readable by the server only. | Reg. 8-9; design phase 1 tests | Code + Ofer | 1 |
| E4 | Access to the face data logged, logs kept at least 24 months and reviewed routinely. | Reg. 10 | Code | 1, 3 |
| E5 | Staff with access trained at least once every 2 years. | Reg. 7(c) | Ofer | Before 5 |
| E6 | A written agreement with AWS that covers what the regulations list, after a risk check, with at least a yearly report from the provider. Check whether AWS's standard data processing terms cover it. | Reg. 15 | Ofer + Lawyer | Before 1 |
| E7 | An independent audit of compliance at least once every 24 months, by someone who isn't the database's own security officer. | Reg. 16(a) | Ofer | After launch |
| E8 | Security incidents discussed at least once a year; a severe incident (a material part of the database exposed or damaged) reported to the PPA immediately, on its online form. | Reg. 11 | Ofer | After launch |
| E9 | Stronger protection for the biometric data itself, such as encryption and keeping it apart from other data. | PPA biometric guidance | Code | 1 |

### F. AWS and sending data abroad

| # | Requirement | Source | Who | Phase |
|---|---|---|---|---|
| F1 | Accept and follow AWS's Biometric Notice and Consent Terms: legally adequate notice naming AWS as the service provider, consent on AWS's behalf, proof of consent on request, deletion instructions when the law requires. Breaking them ends the right to use the service, and the club indemnifies AWS. | AWS Biometric Notice and Consent Terms | Ofer (accepts) + Code | Before 2 |
| F2 | Turn on the AWS AI services opt-out before the first call, so AWS doesn't keep or use the images. | AWS Rekognition FAQs (cited in the design doc) | Ofer | Before 2 |
| F3 | Process and store in an EU region set in code. The PPA treats EU member states as having adequate protection, so the transfer itself is allowed. | Transfer of Data to Databases Abroad Regs 2001, Reg. 1; PPA statement of 1 July 2020 | Code | 1 |
| F4 | Get a written undertaking from the recipient (AWS) that it protects the data and doesn't pass it on, except as the contract allows. Check whether AWS's standard terms give this. | Transfer Regs (written undertaking); PPA position on onward transfer (13 Oct 2024) | Ofer + Lawyer | Before 1 |
| F5 | List the transfer to AWS in the database definition document (E1) and the privacy policy (G1). | Reg. 2; Transfer Regs | Ofer + Code | 5 |

### G. Disclosure: privacy policy and App Store

| # | Requirement | Source | Who | Phase |
|---|---|---|---|---|
| G1 | The privacy policy (Hebrew and English) explains face search: what is collected, how, every use, AWS as processor in the EU, retention and deletion, and how to withdraw. Updated before launch. | Apple 5.1.1(i); PPL §11 | Code + Lawyer (wording) | 5 |
| G2 | App Store privacy label: add **Sensitive Info** (biometric data), linked to the user, and check **Photos or Videos**. Detection that runs only on the phone and never leaves it isn't "collected" (relevant to options C and G). | Apple, App privacy details | Ofer (App Store Connect) | 5 |
| G3 | Clear purpose strings for camera and photo access when the selfie is taken in the app. | Apple 5.1.1(ii) | Code (native) | 2 |
| G4 | A dated exposure entry in CLAUDE.md, as for every change to what leaves the server. | Repo convention | Code | 5 |

### H. Consequences, for weighing the decision

- **Administrative fines** from the PPA after Amendment 13 can be calculated per person in the database (one source gives up to NIS 100 per person), and grow for continuing violations. The PPA can also order processing to stop.
- **Damages without proof of harm:** courts can award them for privacy violations. Sources give different figures (from NIS 10,000 for listed database violations up to around NIS 65,000 to 100,000 per violation under the older section), so the lawyer should give the current numbers.
- **Criminal offences** exist for wilful privacy violations and some database violations.
- **AWS:** breaking its biometric terms means losing the service and indemnifying AWS.

## What can be built now, and what waits

| Work | Status | Why |
|---|---|---|
| Phase 0: switch the current version off and purge its data | **Now** | Reduces risk; deleting data needs no new consent. Whether anything else is owed for data processed before an opt-in existed is design lawyer question 8. |
| Option B: albums from the sessions a member ran | **Now** | Uses run dates and albums members already see; no biometric data. |
| Option C: face boxes on the member's own device | **Build now, launch after one answer** | Launch waits on design lawyer question 7 (is on-device detection biometric processing). If nothing leaves the device, Apple doesn't count it as collected. |
| Documents E1, E2 drafted | **Can start now** | Useful for the whole app, not only faces; the lawyer reviews them. |
| Option D, phases 1 to 5 | **Waits** | Needs A1 to A5, the lawyer's answers, the AWS terms (F1, F2, F4) and owner approval of the migrations. |

## Questions for the lawyer

Start with the 8 questions in the design doc ([Questions for a lawyer](reviews/face-recognition-2026-12-15.md#questions-for-a-lawyer)). This research adds:

9. Who is the database owner in law (the club's legal form, or Ofer personally), and does that change the security level or any other duty (A1)?
10. Is the database at the medium level of the Data Security Regulations, and is it already there because of other data the app holds (section E)?
11. Do AWS's standard data processing terms meet Reg. 15 and the Transfer Regulations' written undertaking, or is something extra needed (E6, F4)?
12. Is a privacy impact assessment required for option D, or only recommended (A4)?
13. What are the current fine and damages figures that would apply to a club of this size (H)?

## Sources (read 2026-12-18 and 2026-12-19)

Law and regulator:
- Library of Congress, [Israel: Amendment to Privacy Protection Law goes into effect](https://www.loc.gov/item/global-legal-monitor/2025-11-17/israel-amendment-to-privacy-protection-law-goes-into-effect/) (definition, §8A, §17B, damages)
- [Privacy Protection (Data Security) Regulations 5777-2017, English translation](https://www.gov.il/BlobFolder/legalinfo/data_security_regulation/en/5777%E2%80%932017.pdf) (gov.il)
- Chambers, [Data Protection & Privacy 2026: Israel](https://chambers.com/practice-guides/guides/data-protection-privacy-2026/israel/law-and-practice)
- Baker McKenzie, Israel handbook: [DPOs and notification](https://resourcehub.bakermckenzie.com/en/resources/global-data-and-cyber-handbook/emea/israel/topics/dpos-and-notification-requirements), [penalties](https://resourcehub.bakermckenzie.com/en/resources/global-data-and-cyber-handbook/emea/israel/topics/regulators-enforcement-priorities-and-penalties), [security and breach notification](https://resourcehub.bakermckenzie.com/en/resources/global-data-and-cyber-handbook/emea/israel/topics/security-requirements-and-breach-notification), [international transfer](https://resourcehub.bakermckenzie.com/en/resources/global-data-and-cyber-handbook/emea/israel/topics/international-data-transfer)
- DLA Piper, [Data protection in Israel](https://www.dlapiperdataprotection.com/?c=IL)
- Gornitzky, [PPA publishes new guidance on obtaining consent](https://www.gornitzky.com/israeli-privacy-protection-authority-publishes-new-guidance-on-obtaining-consent/) (position paper of 25 Feb 2026)
- Pearl Cohen, [New guidance on biometric identification systems](https://www.pearlcohen.com/new-guidance-on-biometric-identification-systems/) (PPA, employment, 2024)
- Pearl Cohen, [PPA draft guidance on age assurance](https://www.pearlcohen.com/israeli-privacy-protection-authority-publishes-draft-guidance-on-age-assurance/) (June 2026)
- IAPP, [Israel marks a new era in privacy law](https://iapp.org/news/a/israel-marks-a-new-era-in-privacy-law-amendment-13-ushers-in-sweeping-reform)

Platforms:
- Apple, [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) (5.1.1, 5.1.2(vi), 5.1.4)
- Apple, [App privacy details on the App Store](https://developer.apple.com/es/support/app-privacy-on-the-app-store/)
- AWS, [Biometric Notice and Consent Terms](https://aws.amazon.com/legal/biometric-notice-and-consent-terms)
- AWS, [Amazon Rekognition FAQs](https://aws.amazon.com/rekognition/faqs/)
