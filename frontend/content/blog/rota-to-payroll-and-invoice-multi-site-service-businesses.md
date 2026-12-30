---
title: "From rota to payroll and invoice: how multi-site service businesses connect shifts to billing"
seoTitle: "From Rota to Payroll and Invoice | ControlOps"
slug: "rota-to-payroll-and-invoice-multi-site-service-businesses"
description: "How multi-site service businesses turn published rota shifts into payroll information and client invoices, and why pay and invoice hours can differ."
summary: "Multi-site service businesses connect shifts to billing by publishing one rota and using it as the source for both staff pay information and client invoices. Pay rates and client charge rates are held separately, so the same shift can produce different hours and amounts. ControlOps prepares both from published rota shifts."
author: "ControlOps Team"
published: "2026-12-30"
updated: "2026-12-30"
keywords: ["rota to payroll software"]
order: 3
---

## Why is it hard to connect shifts to billing?

In shift-based service businesses, the same assignment data should drive payroll and invoicing, but the two often live in separate processes. ControlOps' industry pages list similar problems for security, cleaning, event and temporary staffing businesses: rota files that are hard to keep current, different pay and charge rates across sites and contract types, and payroll and billing that trail behind completed work.

Each hand-off, such as copying hours from a rota into a pay sheet and again into an invoice, is another place for a change to be missed. A system where the published rota is the single source removes some of those hand-offs, although the rates, breaks and adjustments still need to be right. ControlOps' homepage puts the goal as "from shift to invoice".

## What does "rota to payroll and invoice" mean in practice?

It describes one flow with four stages:

1. **Set up.** Sites, clients, employees and contractors, rates and allowances are recorded.
2. **Plan and publish.** A rota is drafted, shifts are placed with site, time, break and rate, and the rota is published.
3. **Record what happened.** Attendance is marked, for example on time, late, absent, no show or cancelled.
4. **Bill.** Payroll information and client invoices are prepared from the published shift data.

ControlOps' platform page lists these as connected modules: workforce management, sites and locations, rotas and shifts, workforce documents, rates and allowances, payroll preparation, client invoicing and operational dashboards. See the [platform overview](/platform).

## How does a published rota feed payroll preparation?

In ControlOps, payroll is imported from published rota payable totals, by employee, site or rota. The hours and amounts come from on-time and late shifts already calculated on the rota, and payroll does not recalculate rates. Each record can be edited to correct hours, rate, allowances or the bank and cash split.

Each shift has a job type. An hourly job pays the rate for every hour worked, while a per-job shift pays the job rate once, whatever its length. Allowances are configured with their rates and amounts, and each can be marked as feeding into payroll. A cancelled shift records whether it was paid, and a paid cancellation records agreed payment hours for payroll.

The site describes this as payroll *preparation*. It does not describe statutory payroll processing or RTI submission, so a business should confirm with its payroll provider how prepared pay information is used. See the [payroll, invoices and payments guide](/help/payroll-invoices).

## What is the difference between a pay rate and a charge rate?

The pay rate is what the business pays the worker for the work. The charge rate is what the business bills the client for it. They are separate figures, and the gap between them is what a service business uses to cover its costs and margin.

ControlOps holds both. Sites carry default hourly rates, used for pay and billing when a shift does not override the rate. Employee pay rates and client charge rates are applied to the work they relate to, which matters most where different sites and contracts use different rates. The help centre advises keeping site rates and guard rates up to date so payroll and invoices resolve the correct hourly amount.

## Why can invoice hours differ from payroll hours?

Because payroll and invoices treat the unpaid break differently by default. Rota hours are net of the unpaid break, which is what staff are paid for. Invoices charge the client independently: by default the full shift, unless the shift has "Invoice without break" unticked or the invoice is generated with "Deduct the staff break". For an overview of rest entitlements, read our [guide to UK working time rules for shift workers](/blog/uk-working-time-rules-shift-workers), and check [GOV.UK guidance on rest breaks at work](https://www.gov.uk/rest-breaks-work). This is general guidance, not legal advice.

Example for illustration only, with no rates: a shift runs for eight hours with a 30-minute unpaid break. Staff are paid for 7.5 hours. On default settings, the client invoice is for the full eight hours. The two figures differ because they answer different questions, what staff are owed and what the client agreed to be charged.

Paid cancellations work in a similar way. They record agreed payment hours for payroll and agreed client hours for invoicing, which can differ. Anyone setting up billing should check how each client's contract treats breaks and cancellations, then configure the settings to match. The help centre's [FAQ](/help/faq) explains the difference between rota and payroll hours.

## How are client invoices created from shifts?

Invoices are generated from published rota shift hours for a billing period, by client or by site. Clients hold customer accounts and contracts, and sites and invoices are linked to the right client so billing stays organised.

After generation, an invoice can be viewed, edited, duplicated, exported as a PDF, and tracked through payment. The next step is offered on the invoice list: send a draft, record payment once sent, send a reminder when overdue, and send a receipt when paid. The company logo and bank details from company settings appear on invoices, and email sending uses the company's own SMTP settings.

Invoices also use published rota data directly, not the assignments list. Publishing is therefore the step that matters: shifts that have not been published will not feed payroll or invoices.

## What should be checked before billing?

A short checklist reduces corrections later. It is based on how ControlOps works, and a business can adapt it:

- Site rates, employee rates and allowances are up to date.
- The rota is published, not left as a draft.
- Attendance is marked, including late, absent, no-show and cancelled shifts.
- Cancelled shifts show whether they were paid and the agreed hours.
- Breaks and the invoice-break setting match the client contract.
- Special days, such as bank holidays or double-rate dates, are configured.
- The billing period and client or site filter are correct.
- Payroll records are reviewed and edited before they are finalised.

Reports then give a second view: the reports library includes attendance, lateness, overtime, early finish and invoices. See [reports](/help/reports).

If you are choosing a system, read our [comparison of rota and workforce management software for UK service businesses](/blog/best-rota-workforce-management-software-uk-service-businesses-2027) or read our [guide to Deputy alternatives for UK security and facilities companies](/blog/deputy-alternatives-uk-security-facilities).

## Which businesses is this suited to?

ControlOps is built for shift-based service businesses that deploy employees and contractors across client sites. The site gives these examples:

- [Security](/industries/security): guards, subcontractors, SIA records and guard shifts billed to clients.
- [Cleaning and facilities](/industries/cleaning-facilities): mobile teams across customer locations with different pay and charge rates.
- [Event staffing](/industries/event-staffing): temporary workers, venues and variable rates.
- [Temporary staffing](/industries/temporary-staffing): pay and charge rates aligned to each assignment.

Other sectors are asked to book a demonstration to confirm fit. The guide to [security guard scheduling software](/blog/security-guard-scheduling-software-uk) covers the security case in more detail. Our [guide to managing multi-site cleaning rotas](/blog/how-to-manage-multi-site-cleaning-rotas) covers cleaning contracts and travel between sites.

## What does ControlOps not do?

ControlOps prepares payroll information; it is not described as a payroll bureau or statutory payroll product. The site does not state integrations with accounting or payroll packages. The platform helps organisations maintain operational and workforce records and does not guarantee regulatory compliance or replace the checks and responsibilities of the customer's organisation. Import options for existing spreadsheets depend on the format and the features currently available, so the team asks to review the data first.

## Frequently asked questions

### How do you turn a rota into payroll?

Publish the rota, then prepare pay from the published shifts' payable totals, using the right rates and allowances. In ControlOps, payroll records come from published rota shifts and can be edited before finalising. It is payroll preparation, not payroll processing.

### How do you invoice a client from a rota?

Generate the invoice from published rota shift hours for the billing period, by client or site, using the client's charge rates. In ControlOps the invoice can then be edited, exported as a PDF and tracked through payment.

### What is the difference between pay rate and charge rate?

The pay rate is what the business pays a worker. The charge rate is what it bills the client. They are held separately, so the same shift can produce different amounts for payroll and invoicing.

### Why do payroll hours and invoice hours differ in ControlOps?

Payroll uses hours net of the unpaid break. Invoices by default charge the full shift, unless "Invoice without break" is unticked or the invoice is generated with "Deduct the staff break".

### Does ControlOps run statutory payroll?

No. ControlOps describes its feature as payroll preparation from published rota shifts. The site does not describe statutory payroll or RTI submission.

### Can I try ControlOps before subscribing?

ControlOps offers a 180-day free trial; a card is required and prices exclude VAT. A tailored demonstration can also be booked.

## Key facts

- **Flow:** publish a rota, mark attendance, then prepare payroll information and client invoices from the same shifts.
- **Rates:** pay rates and client charge rates are held separately; sites carry default hourly rates.
- **Breaks:** rota and payroll hours are net of the unpaid break; invoices charge the full shift by default.
- **Payroll:** preparation from published rota payable totals, editable before finalising; not statutory payroll.
- **Invoices:** generated by client or site for a billing period; PDF export, payment, receipt and reminder steps.
- **Trial:** 180-day free trial, card required; prices exclude VAT.
- **Caveat:** ControlOps does not guarantee regulatory compliance.

**Next step:** [Book a demo](/book-demo) or view [pricing](/pricing).
