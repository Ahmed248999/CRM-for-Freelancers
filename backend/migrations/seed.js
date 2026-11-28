#!/usr/bin/env node
// ==============================================================================
// backend/migrations/seed.js — Rich Demo & Test Data Seeder
// Populates all Freelancer CRM PostgreSQL tables (users, clients, deals,
// deal_stage_changes, interactions, proposals, reminders, login_attempts,
// audit_events) with rich multi-currency, multi-tenant data and dashboard edge
// cases (dormant deals >7 days, overdue/due-today/upcoming/completed reminders,
// 3 active freelancers, 1 suspended user, and 2 administrators).
//
// Usage:
//   npm run seed             # Safe idempotent seed (skips if already seeded)
//   npm run seed -- --reset  # Deletes demo users & cascades, then re-seeds fresh
// ==============================================================================

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { getPool, withTransaction } from '../shared/config/db.js';
import { getEnvString, isValidPostgresUrl } from '../shared/config/env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const BCRYPT_COST = 12;
const RESET_MODE = process.argv.includes('--reset');
const DEMO_PASSWORD = getEnvString('SEED_DEMO_PASSWORD', 'DemoPass123!');

const SEED_EMAILS = [
  'alex@northstar.studio',
  'maya@atelier.design',
  'tariq@cloudcraft.dev',
  'suspended@demo.studio',
  'admin@freelancercrm.local',
  'secops@freelancercrm.local',
];

function hoursFromNow(hours) {
  return new Date(Date.now() + hours * 3600 * 1000).toISOString();
}

function daysAgo(days) {
  return new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
}

function dateOffsetDays(days) {
  return new Date(Date.now() + days * 24 * 3600 * 1000).toISOString().slice(0, 10);
}

export async function runSeed() {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, BCRYPT_COST);

  return withTransaction(async (client) => {
    const existing = await client.query(
      `SELECT id, email FROM users WHERE email = ANY($1::text[])`,
      [SEED_EMAILS]
    );

    if (existing.rows.length > 0 && !RESET_MODE) {
      return {
        skipped: true,
        existingCount: existing.rows.length,
      };
    }

    if (existing.rows.length > 0 && RESET_MODE) {
      const existingIds = existing.rows.map((r) => r.id);
      await client.query(`DELETE FROM audit_events WHERE actor_user_id = ANY($1::uuid[])`, [existingIds]);
      await client.query(`DELETE FROM login_attempts WHERE email = ANY($1::text[])`, [SEED_EMAILS]);
      await client.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [existingIds]);
    }

    // ------------------------------------------------------------------------
    // 1. Users (3 Active Freelancers, 1 Suspended Freelancer, 2 Administrators)
    // ------------------------------------------------------------------------
    const insertUser = async ({ email, fullName, role, status, baseCurrency }) => {
      const { rows } = await client.query(
        `INSERT INTO users (email, password_hash, full_name, role, status, base_currency)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, email, full_name, role, status, base_currency`,
        [email, passwordHash, fullName, role, status, baseCurrency]
      );
      return rows[0];
    };

    const alex = await insertUser({
      email: 'alex@northstar.studio',
      fullName: 'Alex Rivera',
      role: 'freelancer',
      status: 'active',
      baseCurrency: 'USD',
    });

    const maya = await insertUser({
      email: 'maya@atelier.design',
      fullName: 'Maya Lindholm',
      role: 'freelancer',
      status: 'active',
      baseCurrency: 'EUR',
    });

    const tariq = await insertUser({
      email: 'tariq@cloudcraft.dev',
      fullName: 'Tariq Mansour',
      role: 'freelancer',
      status: 'active',
      baseCurrency: 'GBP',
    });

    const suspendedUser = await insertUser({
      email: 'suspended@demo.studio',
      fullName: 'Jordan Blake',
      role: 'freelancer',
      status: 'suspended',
      baseCurrency: 'GBP',
    });

    const admin = await insertUser({
      email: 'admin@freelancercrm.local',
      fullName: 'Nadia Hassan (Security Admin)',
      role: 'admin',
      status: 'active',
      baseCurrency: 'USD',
    });

    const secopsAdmin = await insertUser({
      email: 'secops@freelancercrm.local',
      fullName: 'Liam O-Connor (Cloud Governance)',
      role: 'admin',
      status: 'active',
      baseCurrency: 'EUR',
    });

    // ------------------------------------------------------------------------
    // 2. Clients & Leads (16 contacts across 3 isolated freelancer workspaces)
    // ------------------------------------------------------------------------
    const insertClient = async (ownerId, { name, company, email, phone, type, notes }) => {
      const { rows } = await client.query(
        `INSERT INTO clients (owner_id, name, company, email, phone, type, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, name, company, type`,
        [ownerId, name, company, email, phone, type, notes]
      );
      return rows[0];
    };

    // Alex's workspace (9 contacts: 5 clients, 4 leads)
    const finpulse = await insertClient(alex.id, {
      name: 'Hannah Lindqvist',
      company: 'FinPulse Technologies',
      email: 'hannah@finpulse.io',
      phone: '+46 70 555 0142',
      type: 'client',
      notes: 'Retained for Q3/Q4 cloud security architecture and frontend performance audit.',
    });

    const crescent = await insertClient(alex.id, {
      name: 'Omar Al-Mansoor',
      company: 'Crescent Logistics Group',
      email: 'omar@crescentlogistics.ae',
      phone: '+971 50 555 0198',
      type: 'client',
      notes: 'Multi-region shipping portal redesign. Prefers milestone billing in AED.',
    });

    const lumina = await insertClient(alex.id, {
      name: 'Claire Beaumont',
      company: 'Lumina Health',
      email: 'claire@luminahealth.eu',
      phone: '+33 6 55 50 18 22',
      type: 'client',
      notes: 'Completed GDPR compliance dashboard; interested in Phase 2 analytics module.',
    });

    const kairoCloud = await insertClient(alex.id, {
      name: 'Kenji Takahashi',
      company: 'Kairo Cloud Robotics',
      email: 'kenji@kairorobotics.jp',
      phone: '+81 3 5550 8821',
      type: 'client',
      notes: 'IoT telemetry dashboard and CloudWatch alerting pipeline in Tokyo region.',
    });

    const meridianPay = await insertClient(alex.id, {
      name: 'Priya Nair',
      company: 'Meridian Pay SG',
      email: 'priya@meridianpay.sg',
      phone: '+65 9123 4401',
      type: 'client',
      notes: 'PCI-DSS microservice segmentation and multi-currency settlement reporting.',
    });

    const orbit = await insertClient(alex.id, {
      name: 'David Chen',
      company: 'Orbit Retail Systems',
      email: 'dchen@orbitretail.ca',
      phone: '+1 416 555 0175',
      type: 'lead',
      notes: 'Evaluating serverless inventory sync migration from legacy monolith.',
    });

    const atelierVerde = await insertClient(alex.id, {
      name: 'Sofia Rossi',
      company: 'Atelier Verde',
      email: 'sofia@atelierverde.it',
      phone: '+39 02 5550 1420',
      type: 'lead',
      notes: 'Inbound inquiry for B2B wholesale storefront and ERP webhook integration.',
    });

    const signalflow = await insertClient(alex.id, {
      name: 'Marcus Vance',
      company: 'SignalFlow AI',
      email: 'marcus@signalflow.co.uk',
      phone: '+44 20 7946 0821',
      type: 'lead',
      notes: 'Needs security review and SOC2 readiness sprint before Series A close.',
    });

    const apexBio = await insertClient(alex.id, {
      name: 'Rachel Holloway',
      company: 'Apex BioLabs',
      email: 'rachel@apexbiolabs.us',
      phone: '+1 617 555 0194',
      type: 'lead',
      notes: 'Exploring HIPAA-aligned data ingestion portal with automated audit exports.',
    });

    // Maya's isolated workspace (4 contacts: 2 clients, 2 leads)
    const nordicSolar = await insertClient(maya.id, {
      name: 'Erik Solberg',
      company: 'Nordic Solar Grid',
      email: 'erik@nordicsolar.no',
      phone: '+47 90 55 01 11',
      type: 'client',
      notes: 'Brand identity system and investor deck design.',
    });

    const helvetiaWatch = await insertClient(maya.id, {
      name: 'Lukas Meier',
      company: 'Helvetia Horology',
      email: 'lukas@helvetia-horology.ch',
      phone: '+41 44 555 0234',
      type: 'client',
      notes: 'Bespoke editorial e-commerce catalog billed in CHF.',
    });

    const kovaStudio = await insertClient(maya.id, {
      name: 'Lina Kovacs',
      company: 'Kova Architecture',
      email: 'lina@kova-arch.de',
      phone: '+49 30 5550 2290',
      type: 'lead',
      notes: 'Portfolio website refresh with custom typography.',
    });

    const vanderMeer = await insertClient(maya.id, {
      name: 'Bram van der Meer',
      company: 'Delta Mobility BV',
      email: 'bram@deltamobility.nl',
      phone: '+31 20 555 0183',
      type: 'lead',
      notes: 'EV fleet mobile app UX overhaul and design token system.',
    });

    // Tariq's isolated workspace (3 contacts: 2 clients, 1 lead)
    const nileFintech = await insertClient(tariq.id, {
      name: 'Salma El-Sayed',
      company: 'NilePay Digital',
      email: 'salma@nilepay.eg',
      phone: '+20 100 555 0144',
      type: 'client',
      notes: 'Serverless API Gateway hardening and fraud webhook orchestration.',
    });

    const riyadhVentures = await insertClient(tariq.id, {
      name: 'Faisal Al-Qahtani',
      company: 'Riyadh Cloud Ventures',
      email: 'faisal@riyadhventures.sa',
      phone: '+966 55 555 0172',
      type: 'client',
      notes: 'Multi-tenant SaaS portfolio observability using AWS CloudWatch.',
    });

    const thamesData = await insertClient(tariq.id, {
      name: 'Charlotte Kemp',
      company: 'Thames Data Analytics',
      email: 'charlotte@thamesdata.co.uk',
      phone: '+44 20 7946 0512',
      type: 'lead',
      notes: 'PostgreSQL performance tuning and serverless reporting migration.',
    });

    // ------------------------------------------------------------------------
    // 3. Deals (20 multi-currency deals across all 5 stages & 10 currencies)
    // ------------------------------------------------------------------------
    const insertDeal = async (
      ownerId,
      clientId,
      { title, amount, currency, stage, expectedCloseDate, notes, lastActivityAt }
    ) => {
      const { rows } = await client.query(
        `INSERT INTO deals (owner_id, client_id, title, amount, currency, stage, expected_close_date, notes, last_activity_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, title, stage, amount, currency`,
        [ownerId, clientId, title, amount, currency, stage, expectedCloseDate, notes, lastActivityAt]
      );
      return rows[0];
    };

    // Alex's 12 deals
    const dealNew = await insertDeal(alex.id, atelierVerde.id, {
      title: 'B2B Wholesale Portal & ERP Webhooks',
      amount: 6400,
      currency: 'EUR',
      stage: 'New',
      expectedCloseDate: dateOffsetDays(30),
      notes: 'Initial scope call scheduled for next week.',
      lastActivityAt: daysAgo(1),
    });

    const dealNewBio = await insertDeal(alex.id, apexBio.id, {
      title: 'HIPAA Audit Export & Compliance Portal',
      amount: 16200,
      currency: 'USD',
      stage: 'New',
      expectedCloseDate: dateOffsetDays(45),
      notes: 'Inbound referral from Lumina Health; preparing discovery agenda.',
      lastActivityAt: daysAgo(2),
    });

    const dealContactedDormant = await insertDeal(alex.id, orbit.id, {
      title: 'Serverless Inventory Sync Migration',
      amount: 14500,
      currency: 'CAD',
      stage: 'Contacted',
      expectedCloseDate: dateOffsetDays(21),
      notes: 'Sent architecture questionnaire; awaiting engineering lead reply.',
      lastActivityAt: daysAgo(10), // Dormant >7 days
    });

    const dealContactedActive = await insertDeal(alex.id, kairoCloud.id, {
      title: 'CloudWatch Anomaly Alerting Phase 2',
      amount: 1450000,
      currency: 'JPY',
      stage: 'Contacted',
      expectedCloseDate: dateOffsetDays(25),
      notes: 'Reviewing alert thresholds and SNS routing requirements.',
      lastActivityAt: daysAgo(3),
    });

    const dealNegotiatingActive = await insertDeal(alex.id, signalflow.id, {
      title: 'SOC2 Cloud Security Hardening Sprint',
      amount: 9800,
      currency: 'GBP',
      stage: 'Negotiating',
      expectedCloseDate: dateOffsetDays(10),
      notes: 'Reviewing SOW redlines and milestone payment split.',
      lastActivityAt: daysAgo(2),
    });

    const dealNegotiatingDormant = await insertDeal(alex.id, lumina.id, {
      title: 'Phase 2 Clinical Analytics Module',
      amount: 11200,
      currency: 'EUR',
      stage: 'Negotiating',
      expectedCloseDate: dateOffsetDays(14),
      notes: 'Procurement team reviewing final contract pricing.',
      lastActivityAt: daysAgo(12), // Dormant >7 days
    });

    const dealNegotiatingSg = await insertDeal(alex.id, meridianPay.id, {
      title: 'Multi-Currency Settlement Microservice',
      amount: 22500,
      currency: 'SGD',
      stage: 'Negotiating',
      expectedCloseDate: dateOffsetDays(9),
      notes: 'Validating DynamoDB TTL caching SLA with CTO.',
      lastActivityAt: daysAgo(9), // Dormant >7 days
    });

    const dealWon1 = await insertDeal(alex.id, finpulse.id, {
      title: 'Zero-Trust API Gateway & Auth Overhaul',
      amount: 18500,
      currency: 'USD',
      stage: 'Won',
      expectedCloseDate: dateOffsetDays(-12),
      notes: 'Signed and kicked off; milestone 1 delivered.',
      lastActivityAt: daysAgo(4),
    });

    const dealWon2 = await insertDeal(alex.id, crescent.id, {
      title: 'Fleet Tracking Portal Redesign',
      amount: 42000,
      currency: 'AED',
      stage: 'Won',
      expectedCloseDate: dateOffsetDays(-20),
      notes: 'Completed initial discovery and signed full delivery contract.',
      lastActivityAt: daysAgo(6),
    });

    const dealWon3 = await insertDeal(alex.id, kairoCloud.id, {
      title: 'Robotics Fleet Telemetry Ingestion API',
      amount: 2400000,
      currency: 'JPY',
      stage: 'Won',
      expectedCloseDate: dateOffsetDays(-28),
      notes: 'Deployed cleanly to production with zero downtime.',
      lastActivityAt: daysAgo(5),
    });

    const dealLost = await insertDeal(alex.id, orbit.id, {
      title: 'Legacy POS Maintenance Retainer',
      amount: 4800,
      currency: 'USD',
      stage: 'Lost',
      expectedCloseDate: dateOffsetDays(-15),
      notes: 'Client chose to keep maintenance in-house.',
      lastActivityAt: daysAgo(15),
    });

    const dealLost2 = await insertDeal(alex.id, apexBio.id, {
      title: 'Internal Wiki Migration Script',
      amount: 3200,
      currency: 'USD',
      stage: 'Lost',
      expectedCloseDate: dateOffsetDays(-22),
      notes: 'Deferred until next fiscal quarter due to budget freeze.',
      lastActivityAt: daysAgo(22),
    });

    // Maya's 4 isolated deals
    const mayaDealWon = await insertDeal(maya.id, nordicSolar.id, {
      title: 'Series B Visual Identity & Design System',
      amount: 12000,
      currency: 'EUR',
      stage: 'Won',
      expectedCloseDate: dateOffsetDays(-7),
      notes: 'Final brand book approved.',
      lastActivityAt: daysAgo(3),
    });

    const mayaDealWonChf = await insertDeal(maya.id, helvetiaWatch.id, {
      title: 'Editorial Product Showcase Redesign',
      amount: 15800,
      currency: 'CHF',
      stage: 'Won',
      expectedCloseDate: dateOffsetDays(-18),
      notes: 'Launched ahead of Geneva trade show.',
      lastActivityAt: daysAgo(5),
    });

    const mayaDealNeg = await insertDeal(maya.id, kovaStudio.id, {
      title: 'Architectural Portfolio Web Experience',
      amount: 7500,
      currency: 'EUR',
      stage: 'Negotiating',
      expectedCloseDate: dateOffsetDays(12),
      notes: 'Finalizing interactive gallery scope.',
      lastActivityAt: daysAgo(1),
    });

    const mayaDealDormant = await insertDeal(maya.id, vanderMeer.id, {
      title: 'EV Fleet Driver App UX Audit',
      amount: 8900,
      currency: 'EUR',
      stage: 'Contacted',
      expectedCloseDate: dateOffsetDays(19),
      notes: 'Waiting on staging credentials from Amsterdam product team.',
      lastActivityAt: daysAgo(15), // Dormant >7 days
    });

    // Tariq's 4 isolated deals
    const tariqDealWon1 = await insertDeal(tariq.id, nileFintech.id, {
      title: 'API Gateway Security & Rate-Limiting Audit',
      amount: 420000,
      currency: 'EGP',
      stage: 'Won',
      expectedCloseDate: dateOffsetDays(-10),
      notes: 'Delivered penetration test remediation and CSRF defense.',
      lastActivityAt: daysAgo(2),
    });

    const tariqDealWon2 = await insertDeal(tariq.id, riyadhVentures.id, {
      title: 'CloudWatch Centralized Logging Architecture',
      amount: 54000,
      currency: 'SAR',
      stage: 'Won',
      expectedCloseDate: dateOffsetDays(-14),
      notes: 'Rolled out structured JSON log pipelines across 6 Lambdas.',
      lastActivityAt: daysAgo(4),
    });

    const tariqDealNeg = await insertDeal(tariq.id, thamesData.id, {
      title: 'Serverless Reporting Engine Migration',
      amount: 11500,
      currency: 'GBP',
      stage: 'Negotiating',
      expectedCloseDate: dateOffsetDays(8),
      notes: 'Final commercial review scheduled with finance director.',
      lastActivityAt: daysAgo(1),
    });

    const tariqDealDormant = await insertDeal(tariq.id, nileFintech.id, {
      title: 'Automated Reconciliation Worker Lambda',
      amount: 295000,
      currency: 'EGP',
      stage: 'Contacted',
      expectedCloseDate: dateOffsetDays(26),
      notes: 'Shared architecture diagram; waiting for compliance feedback.',
      lastActivityAt: daysAgo(19), // Dormant >7 days
    });

    // ------------------------------------------------------------------------
    // 4. Deal Stage Changes (38 Immutable Transition Ledger Rows)
    // ------------------------------------------------------------------------
    const stageChanges = [
      [dealNew.id, alex.id, null, 'New', daysAgo(2)],
      [dealNewBio.id, alex.id, null, 'New', daysAgo(3)],
      [dealContactedDormant.id, alex.id, null, 'New', daysAgo(16)],
      [dealContactedDormant.id, alex.id, 'New', 'Contacted', daysAgo(10)],
      [dealContactedActive.id, alex.id, null, 'New', daysAgo(8)],
      [dealContactedActive.id, alex.id, 'New', 'Contacted', daysAgo(3)],
      [dealNegotiatingActive.id, alex.id, null, 'New', daysAgo(14)],
      [dealNegotiatingActive.id, alex.id, 'New', 'Contacted', daysAgo(9)],
      [dealNegotiatingActive.id, alex.id, 'Contacted', 'Negotiating', daysAgo(2)],
      [dealNegotiatingDormant.id, alex.id, null, 'New', daysAgo(22)],
      [dealNegotiatingDormant.id, alex.id, 'New', 'Negotiating', daysAgo(12)],
      [dealNegotiatingSg.id, alex.id, null, 'New', daysAgo(17)],
      [dealNegotiatingSg.id, alex.id, 'New', 'Contacted', daysAgo(13)],
      [dealNegotiatingSg.id, alex.id, 'Contacted', 'Negotiating', daysAgo(9)],
      [dealWon1.id, alex.id, null, 'New', daysAgo(30)],
      [dealWon1.id, alex.id, 'New', 'Negotiating', daysAgo(18)],
      [dealWon1.id, alex.id, 'Negotiating', 'Won', daysAgo(12)],
      [dealWon2.id, alex.id, null, 'New', daysAgo(35)],
      [dealWon2.id, alex.id, 'New', 'Won', daysAgo(20)],
      [dealWon3.id, alex.id, null, 'New', daysAgo(45)],
      [dealWon3.id, alex.id, 'New', 'Negotiating', daysAgo(34)],
      [dealWon3.id, alex.id, 'Negotiating', 'Won', daysAgo(28)],
      [dealLost.id, alex.id, null, 'New', daysAgo(25)],
      [dealLost.id, alex.id, 'New', 'Lost', daysAgo(15)],
      [dealLost2.id, alex.id, null, 'New', daysAgo(30)],
      [dealLost2.id, alex.id, 'New', 'Lost', daysAgo(22)],
      [mayaDealWon.id, maya.id, null, 'New', daysAgo(20)],
      [mayaDealWon.id, maya.id, 'New', 'Won', daysAgo(7)],
      [mayaDealWonChf.id, maya.id, null, 'New', daysAgo(30)],
      [mayaDealWonChf.id, maya.id, 'New', 'Negotiating', daysAgo(22)],
      [mayaDealWonChf.id, maya.id, 'Negotiating', 'Won', daysAgo(18)],
      [mayaDealNeg.id, maya.id, null, 'Negotiating', daysAgo(2)],
      [mayaDealDormant.id, maya.id, null, 'Contacted', daysAgo(15)],
      [tariqDealWon1.id, tariq.id, null, 'New', daysAgo(21)],
      [tariqDealWon1.id, tariq.id, 'New', 'Won', daysAgo(10)],
      [tariqDealWon2.id, tariq.id, null, 'Won', daysAgo(14)],
      [tariqDealNeg.id, tariq.id, null, 'Negotiating', daysAgo(3)],
      [tariqDealDormant.id, tariq.id, null, 'Contacted', daysAgo(19)],
    ];

    for (const [dealId, ownerId, fromStage, toStage, changedAt] of stageChanges) {
      await client.query(
        `INSERT INTO deal_stage_changes (deal_id, owner_id, from_stage, to_stage, changed_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [dealId, ownerId, fromStage, toStage, changedAt]
      );
    }

    // ------------------------------------------------------------------------
    // 5. Client Interactions Timeline (22 entries covering all 7 types)
    // ------------------------------------------------------------------------
    const interactions = [
      [
        alex.id,
        finpulse.id,
        dealWon1.id,
        'stage_change',
        'Deal "Zero-Trust API Gateway & Auth Overhaul" moved from Negotiating to Won. Lead automatically promoted to Client.',
        daysAgo(12),
      ],
      [
        alex.id,
        finpulse.id,
        dealWon1.id,
        'meeting',
        'Kickoff workshop with Hannah and backend team to review Lambda IAM boundaries and Neon TLS pooling.',
        daysAgo(4),
      ],
      [
        alex.id,
        signalflow.id,
        dealNegotiatingActive.id,
        'call',
        'Walked Marcus through SOC2 control checklist and 3-week remediation timeline.',
        daysAgo(3),
      ],
      [
        alex.id,
        signalflow.id,
        dealNegotiatingActive.id,
        'proposal',
        'Added proposal "SOC2 Cloud Hardening SOW v2" (GBP 9800.00).',
        daysAgo(2),
      ],
      [
        alex.id,
        orbit.id,
        dealContactedDormant.id,
        'email',
        'Sent serverless migration discovery questions and DynamoDB caching cost estimate.',
        daysAgo(10),
      ],
      [
        alex.id,
        crescent.id,
        dealWon2.id,
        'follow_up',
        'Completed reminder: Confirm Arabic/English RTL layout sign-off with Omar.',
        daysAgo(6),
      ],
      [
        alex.id,
        lumina.id,
        dealNegotiatingDormant.id,
        'note',
        'Claire confirmed legal review is in final queue; ping if no update by end of week.',
        daysAgo(12),
      ],
      [
        alex.id,
        kairoCloud.id,
        dealWon3.id,
        'meeting',
        'Completed production cutover review for Tokyo telemetry pipeline.',
        daysAgo(5),
      ],
      [
        alex.id,
        kairoCloud.id,
        dealContactedActive.id,
        'email',
        'Shared CloudWatch log-group retention policy and SNS escalation matrix.',
        daysAgo(3),
      ],
      [
        alex.id,
        meridianPay.id,
        dealNegotiatingSg.id,
        'call',
        'Reviewed multi-currency FX rate cache TTL and failover handling with Priya.',
        daysAgo(9),
      ],
      [
        alex.id,
        meridianPay.id,
        dealNegotiatingSg.id,
        'proposal',
        'Sent formal settlement microservice proposal (SGD 22500.00).',
        daysAgo(9),
      ],
      [
        alex.id,
        apexBio.id,
        dealNewBio.id,
        'email',
        'Sent introductory capability deck and sample sanitized CloudWatch audit schema.',
        daysAgo(2),
      ],
      [
        alex.id,
        atelierVerde.id,
        dealNew.id,
        'call',
        '15-minute intake call with Sofia on ERP webhook payload limits.',
        daysAgo(1),
      ],
      [
        maya.id,
        nordicSolar.id,
        mayaDealWon.id,
        'meeting',
        'Delivered final Figma token library and typography specimens.',
        daysAgo(3),
      ],
      [
        maya.id,
        helvetiaWatch.id,
        mayaDealWonChf.id,
        'follow_up',
        'Completed reminder: Hand off print-ready brand book and web assets.',
        daysAgo(5),
      ],
      [
        maya.id,
        kovaStudio.id,
        mayaDealNeg.id,
        'proposal',
        'Sent revised interactive portfolio scope with animation milestones.',
        daysAgo(1),
      ],
      [
        maya.id,
        vanderMeer.id,
        mayaDealDormant.id,
        'email',
        'Requested test account access for EV driver companion app.',
        daysAgo(15),
      ],
      [
        tariq.id,
        nileFintech.id,
        tariqDealWon1.id,
        'stage_change',
        'Deal "API Gateway Security & Rate-Limiting Audit" moved from New to Won.',
        daysAgo(10),
      ],
      [
        tariq.id,
        nileFintech.id,
        tariqDealWon1.id,
        'meeting',
        'Presented final OWASP API Top 10 verification report to engineering leadership.',
        daysAgo(2),
      ],
      [
        tariq.id,
        riyadhVentures.id,
        tariqDealWon2.id,
        'follow_up',
        'Completed reminder: Verify CloudWatch FilterLogEvents dashboards across all 6 services.',
        daysAgo(4),
      ],
      [
        tariq.id,
        thamesData.id,
        tariqDealNeg.id,
        'call',
        'Reviewed serverless migration cost savings and timeline with Charlotte.',
        daysAgo(1),
      ],
      [
        tariq.id,
        nileFintech.id,
        tariqDealDormant.id,
        'note',
        'Compliance team reviewing asynchronous settlement retry windows.',
        daysAgo(19),
      ],
    ];

    for (const [ownerId, clientId, dealId, type, summary, occurredAt] of interactions) {
      await client.query(
        `INSERT INTO interactions (owner_id, client_id, deal_id, type, summary, occurred_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [ownerId, clientId, dealId, type, summary, occurredAt]
      );
    }

    // ------------------------------------------------------------------------
    // 6. Proposals (15 strictly https:// proposals across all 4 statuses)
    // ------------------------------------------------------------------------
    const proposals = [
      [
        alex.id,
        finpulse.id,
        dealWon1.id,
        'Zero-Trust API Gateway SOW',
        'https://docs.northstar.studio/proposals/finpulse-zero-trust-sow.pdf',
        18500,
        'USD',
        'accepted',
      ],
      [
        alex.id,
        crescent.id,
        dealWon2.id,
        'Fleet Portal Architecture & UI Proposal',
        'https://docs.northstar.studio/proposals/crescent-fleet-portal.pdf',
        42000,
        'AED',
        'accepted',
      ],
      [
        alex.id,
        kairoCloud.id,
        dealWon3.id,
        'Robotics Telemetry Ingestion Specification',
        'https://docs.northstar.studio/proposals/kairo-telemetry-v1.pdf',
        2400000,
        'JPY',
        'accepted',
      ],
      [
        alex.id,
        signalflow.id,
        dealNegotiatingActive.id,
        'SOC2 Cloud Hardening SOW v2',
        'https://docs.northstar.studio/proposals/signalflow-soc2-v2.pdf',
        9800,
        'GBP',
        'sent',
      ],
      [
        alex.id,
        lumina.id,
        dealNegotiatingDormant.id,
        'Clinical Analytics Phase 2 Scope',
        'https://docs.northstar.studio/proposals/lumina-analytics-p2.pdf',
        11200,
        'EUR',
        'sent',
      ],
      [
        alex.id,
        meridianPay.id,
        dealNegotiatingSg.id,
        'Settlement Microservice & DynamoDB Cache SOW',
        'https://docs.northstar.studio/proposals/meridian-settlement-sow.pdf',
        22500,
        'SGD',
        'sent',
      ],
      [
        alex.id,
        atelierVerde.id,
        dealNew.id,
        'Wholesale Portal Initial Estimate',
        'https://docs.northstar.studio/proposals/atelier-verde-draft.pdf',
        6400,
        'EUR',
        'draft',
      ],
      [
        alex.id,
        apexBio.id,
        dealNewBio.id,
        'HIPAA Audit Export Architecture Draft',
        'https://docs.northstar.studio/proposals/apex-bio-audit-draft.pdf',
        16200,
        'USD',
        'draft',
      ],
      [
        alex.id,
        orbit.id,
        dealLost.id,
        'Legacy POS Retainer Proposal',
        'https://docs.northstar.studio/proposals/orbit-pos-retainer.pdf',
        4800,
        'USD',
        'declined',
      ],
      [
        maya.id,
        nordicSolar.id,
        mayaDealWon.id,
        'Series B Brand Identity Package',
        'https://proposals.atelier.design/nordic-solar-brand.pdf',
        12000,
        'EUR',
        'accepted',
      ],
      [
        maya.id,
        helvetiaWatch.id,
        mayaDealWonChf.id,
        'Helvetia Editorial Showcase Contract',
        'https://proposals.atelier.design/helvetia-showcase.pdf',
        15800,
        'CHF',
        'accepted',
      ],
      [
        maya.id,
        kovaStudio.id,
        mayaDealNeg.id,
        'Kova Web Experience Proposal',
        'https://proposals.atelier.design/kova-2026.pdf',
        7500,
        'EUR',
        'sent',
      ],
      [
        tariq.id,
        nileFintech.id,
        tariqDealWon1.id,
        'NilePay API Security & Hardening SOW',
        'https://proposals.cloudcraft.dev/nilepay-security-audit.pdf',
        420000,
        'EGP',
        'accepted',
      ],
      [
        tariq.id,
        riyadhVentures.id,
        tariqDealWon2.id,
        'Centralized CloudWatch Observability Proposal',
        'https://proposals.cloudcraft.dev/riyadh-cloudwatch.pdf',
        54000,
        'SAR',
        'accepted',
      ],
      [
        tariq.id,
        thamesData.id,
        tariqDealNeg.id,
        'Serverless Reporting Engine Migration SOW',
        'https://proposals.cloudcraft.dev/thames-reporting-sow.pdf',
        11500,
        'GBP',
        'sent',
      ],
    ];

    for (const [ownerId, clientId, dealId, title, documentUrl, amount, currency, status] of proposals) {
      await client.query(
        `INSERT INTO proposals (owner_id, client_id, deal_id, title, document_url, amount, currency, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [ownerId, clientId, dealId, title, documentUrl, amount, currency, status]
      );
    }

    // ------------------------------------------------------------------------
    // 7. Reminders (14 entries: Overdue, Due Today, Upcoming, Completed)
    // ------------------------------------------------------------------------
    const reminders = [
      // Alex (8 reminders)
      [
        alex.id,
        lumina.id,
        dealNegotiatingDormant.id,
        'Check procurement sign-off with Claire Beaumont',
        'Deal has been waiting in Negotiating for over 7 days.',
        daysAgo(2), // Overdue
        'pending',
        null,
      ],
      [
        alex.id,
        meridianPay.id,
        dealNegotiatingSg.id,
        'Follow up on DynamoDB FX caching SLA with Priya Nair',
        'Dormant negotiating deal in SGD — verify contract timeline.',
        daysAgo(1), // Overdue
        'pending',
        null,
      ],
      [
        alex.id,
        orbit.id,
        dealContactedDormant.id,
        'Re-engage David Chen on inventory migration questionnaire',
        'Send concise 3-bullet summary to revive dormant lead.',
        hoursFromNow(2), // Due today
        'pending',
        null,
      ],
      [
        alex.id,
        atelierVerde.id,
        dealNew.id,
        'Send ERP webhook architecture checklist to Sofia Rossi',
        'Include 100 KB payload limit & idempotency notes.',
        hoursFromNow(4), // Due today
        'pending',
        null,
      ],
      [
        alex.id,
        signalflow.id,
        dealNegotiatingActive.id,
        'Follow up on negotiating deal: SOC2 Cloud Security Hardening Sprint',
        'Automatically scheduled 3-day follow-up when deal entered Negotiating stage.',
        hoursFromNow(72), // Upcoming
        'pending',
        null,
      ],
      [
        alex.id,
        kairoCloud.id,
        dealContactedActive.id,
        'Review CloudWatch alarm thresholds with Kenji',
        'Prepare sample FilterLogEvents queries for Tokyo ops team.',
        hoursFromNow(96), // Upcoming
        'pending',
        null,
      ],
      [
        alex.id,
        crescent.id,
        dealWon2.id,
        'Confirm Arabic/English RTL layout sign-off with Omar',
        'Milestone 1 review completed.',
        daysAgo(6),
        'completed',
        daysAgo(6),
      ],
      [
        alex.id,
        finpulse.id,
        dealWon1.id,
        'Verify Neon TLS pooling & Lambda IAM boundaries',
        'Signed off during kickoff workshop.',
        daysAgo(4),
        'completed',
        daysAgo(4),
      ],

      // Maya (3 reminders)
      [
        maya.id,
        vanderMeer.id,
        mayaDealDormant.id,
        'Follow up on EV fleet staging credentials with Bram',
        'Lead inactive for 15 days.',
        daysAgo(3), // Overdue
        'pending',
        null,
      ],
      [
        maya.id,
        kovaStudio.id,
        mayaDealNeg.id,
        'Share interactive prototype link with Lina',
        'Prepare staging preview before Thursday call.',
        hoursFromNow(48), // Upcoming
        'pending',
        null,
      ],
      [
        maya.id,
        helvetiaWatch.id,
        mayaDealWonChf.id,
        'Hand off print-ready brand book and web assets',
        'Delivered final asset bundle.',
        daysAgo(5),
        'completed',
        daysAgo(5),
      ],

      // Tariq (3 reminders)
      [
        tariq.id,
        nileFintech.id,
        tariqDealDormant.id,
        'Check compliance feedback on reconciliation worker Lambda',
        'Dormant deal waiting 19 days.',
        daysAgo(2), // Overdue
        'pending',
        null,
      ],
      [
        tariq.id,
        thamesData.id,
        tariqDealNeg.id,
        'Confirm final SOW approval with Charlotte Kemp',
        'Follow up before finance sign-off.',
        hoursFromNow(3), // Due today
        'pending',
        null,
      ],
      [
        tariq.id,
        riyadhVentures.id,
        tariqDealWon2.id,
        'Verify CloudWatch FilterLogEvents dashboards across all 6 services',
        'Completed post-deployment observability review.',
        daysAgo(4),
        'completed',
        daysAgo(4),
      ],
    ];

    for (const [ownerId, clientId, dealId, title, notes, dueAt, status, completedAt] of reminders) {
      await client.query(
        `INSERT INTO reminders (owner_id, client_id, deal_id, title, notes, due_at, status, completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [ownerId, clientId, dealId, title, notes, dueAt, status, completedAt]
      );
    }

    // ------------------------------------------------------------------------
    // 8. Login Attempts (10 entries) & PII-Free Security Audit Events (16 entries)
    // ------------------------------------------------------------------------
    const loginAttempts = [
      [alex.email, '192.0.2.10', true, daysAgo(4)],
      [alex.email, '192.0.2.10', true, daysAgo(1)],
      [maya.email, '192.0.2.15', true, daysAgo(3)],
      [maya.email, '192.0.2.15', true, daysAgo(1)],
      [tariq.email, '192.0.2.28', true, daysAgo(2)],
      [suspendedUser.email, '198.51.100.42', false, daysAgo(3)],
      [suspendedUser.email, '198.51.100.42', false, daysAgo(3)],
      [suspendedUser.email, '198.51.100.42', false, daysAgo(2)],
      [admin.email, '192.0.2.1', true, daysAgo(1)],
      [secopsAdmin.email, '192.0.2.2', true, daysAgo(1)],
    ];

    for (const [email, ip, succeeded, attemptedAt] of loginAttempts) {
      await client.query(
        `INSERT INTO login_attempts (email, ip_address, succeeded, attempted_at)
         VALUES ($1, $2, $3, $4)`,
        [email, ip, succeeded, attemptedAt]
      );
    }

    const auditRows = [
      [admin.id, 'auth.admin_bootstrapped', 'user', admin.id, 'success', '192.0.2.1', { role: 'admin' }, daysAgo(20)],
      [alex.id, 'auth.register', 'user', alex.id, 'success', '192.0.2.10', { role: 'freelancer', currency: 'USD' }, daysAgo(18)],
      [maya.id, 'auth.register', 'user', maya.id, 'success', '192.0.2.15', { role: 'freelancer', currency: 'EUR' }, daysAgo(16)],
      [tariq.id, 'auth.register', 'user', tariq.id, 'success', '192.0.2.28', { role: 'freelancer', currency: 'GBP' }, daysAgo(14)],
      [suspendedUser.id, 'auth.register', 'user', suspendedUser.id, 'success', '198.51.100.42', { role: 'freelancer', currency: 'GBP' }, daysAgo(12)],
      [suspendedUser.id, 'auth.login_failed', 'user', suspendedUser.id, 'failure', '198.51.100.42', {}, daysAgo(5)],
      [null, 'auth.login_throttled', 'auth', null, 'denied', '198.51.100.42', { attemptCount: 5 }, daysAgo(5)],
      [
        admin.id,
        'admin.user_status_updated',
        'user',
        suspendedUser.id,
        'success',
        '192.0.2.1',
        { previousStatus: 'active', newStatus: 'suspended' },
        daysAgo(4),
      ],
      [
        suspendedUser.id,
        'auth.login_suspended',
        'user',
        suspendedUser.id,
        'denied',
        '198.51.100.42',
        { status: 'suspended' },
        daysAgo(3),
      ],
      [
        admin.id,
        'rbac.access_denied',
        'route',
        'GET /api/clients',
        'denied',
        '192.0.2.1',
        { requiredRoles: 'freelancer', actualRole: 'admin', method: 'GET' },
        daysAgo(3),
      ],
      [
        alex.id,
        'rbac.access_denied',
        'route',
        'GET /api/admin/logs',
        'denied',
        '192.0.2.10',
        { requiredRoles: 'admin', actualRole: 'freelancer', method: 'GET' },
        daysAgo(2),
      ],
      [
        admin.id,
        'admin.user_status_denied',
        'user',
        admin.id,
        'denied',
        '192.0.2.1',
        { reason: 'self_action_forbidden' },
        daysAgo(2),
      ],
      [alex.id, 'auth.login', 'user', alex.id, 'success', '192.0.2.10', { role: 'freelancer' }, daysAgo(1)],
      [maya.id, 'auth.login', 'user', maya.id, 'success', '192.0.2.15', { role: 'freelancer' }, daysAgo(1)],
      [tariq.id, 'auth.login', 'user', tariq.id, 'success', '192.0.2.28', { role: 'freelancer' }, daysAgo(1)],
      [secopsAdmin.id, 'auth.login', 'user', secopsAdmin.id, 'success', '192.0.2.2', { role: 'admin' }, daysAgo(1)],
    ];

    for (const [actorId, action, targetType, targetId, outcome, ip, metadata, createdAt] of auditRows) {
      await client.query(
        `INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome, ip_address, metadata, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
        [actorId, action, targetType, targetId, outcome, ip, JSON.stringify(metadata), createdAt]
      );
    }

    return {
      skipped: false,
      summary: {
        users: 6,
        clients: 16,
        deals: 20,
        deal_stage_changes: stageChanges.length,
        interactions: interactions.length,
        proposals: proposals.length,
        reminders: reminders.length,
        login_attempts: loginAttempts.length,
        audit_events: auditRows.length,
      },
    };
  });
}

// Run when invoked directly via CLI (`node backend/migrations/seed.js`)
const isDirectExecution = process.argv[1] && process.argv[1].endsWith('seed.js');

if (isDirectExecution) {
  if (!isValidPostgresUrl(process.env.DATABASE_URL)) {
    console.error('ERROR: DATABASE_URL must be set to a valid PostgreSQL / Neon URL in .env before running seed.');
    process.exit(1);
  }

  runSeed()
    .then(async (result) => {
      if (result.skipped) {
        console.log('Seed skipped: demo accounts already exist. Re-run with --reset to wipe and re-seed.');
      } else {
        console.log('Database seeded successfully:', JSON.stringify(result.summary, null, 2));
        console.log('\nDemo Login Accounts (password: ' + DEMO_PASSWORD + '):');
        console.log('  Freelancer 1 (USD, 9 clients, 12 deals) : alex@northstar.studio');
        console.log('  Freelancer 2 (EUR, 4 clients, 4 deals)  : maya@atelier.design');
        console.log('  Freelancer 3 (GBP, 3 clients, 4 deals)  : tariq@cloudcraft.dev');
        console.log('  Suspended Freelancer                    : suspended@demo.studio');
        console.log('  Administrator 1 (Security Admin)        : admin@freelancercrm.local');
        console.log('  Administrator 2 (Cloud Governance)      : secops@freelancercrm.local');
      }
      const pool = getPool();
      if (typeof pool.end === 'function') {
        await pool.end();
      }
    })
    .catch((err) => {
      console.error('Seed failed:', err?.message || err);
      process.exit(1);
    });
}
