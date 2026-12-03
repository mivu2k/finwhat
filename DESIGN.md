---
name: ExpenseChat
description: Expenses as conversations; receipts, approvals and payments in one calm, frosted ledger.
colors:
  ledger-teal: "#0F766E"
  ledger-teal-deep: "#0B524D"
  ledger-teal-mist: "#DDF1EE"
  ledger-teal-night: "#3CC4B4"
  morning-paper: "#EEF2F6"
  night-ink-ground: "#0D1117"
  ink: "#14171B"
  ink-muted: "#4A525C"
  ink-faint: "#727B86"
  paper-ink: "#EEF0F2"
  danger: "#C02B2B"
  warn: "#8A5A00"
  status-draft: "#7B8490"
  status-submitted: "#3B7DD8"
  status-under-review: "#8B6CD8"
  status-approved: "#2E9E62"
  status-rejected: "#D9534F"
  status-needs-info: "#E08A2E"
  status-unpaid: "#C9962B"
  status-paid: "#169C8C"
typography:
  display:
    fontFamily: "system-ui (platform sans: Roboto on Android, SF on iOS)"
    fontSize: "30px"
    fontWeight: 800
    letterSpacing: "-0.5px"
  title:
    fontFamily: "system-ui"
    fontSize: "20px"
    fontWeight: 800
  headline:
    fontFamily: "system-ui"
    fontSize: "17px"
    fontWeight: 800
  body:
    fontFamily: "system-ui"
    fontSize: "15px"
    fontWeight: 400
  label:
    fontFamily: "system-ui"
    fontSize: "12px"
    fontWeight: 600
rounded:
  sm: "10px"
  md: "14px"
  lg: "20px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.ledger-teal}"
    textColor: "#FFFFFF"
    rounded: "{rounded.md}"
    height: "52px"
    padding: "0 20px"
  button-ghost:
    textColor: "{colors.ledger-teal}"
    rounded: "{rounded.md}"
    height: "52px"
  chip:
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    height: "40px"
    padding: "0 14px"
  card:
    rounded: "{rounded.lg}"
    padding: "16px"
  input:
    rounded: "{rounded.md}"
    height: "52px"
---

# Design System: ExpenseChat

## Overview

**Creative North Star: "The Frosted Ledger"**

ExpenseChat keeps money serious and the interface quiet. Every expense is a thread in a channel; the screen's job is to show what is owed, what is waiting and what to do next, in large clear numbers. The default world is frosted glass over a slowly drifting field of soft colour: panels are translucent, edges catch a thin line of light, and the colour behind them moves just enough that the app never feels static.

The system is themeable by design. Each person picks a light/dark mode, an accent hue, one of seven styles (Minimalism, Glassmorphism, Neumorphism, Skeuomorphism, Flat, Material, Bento) and optionally a three-colour palette (base 60% / support 30% / accent 10%). All of it is saved with the profile. Styles change surfaces, corners and press feel; they never change layout, copy or status colours. Density is comfortable on phones: 44–52px touch targets, 16px gutters.

**Key Characteristics:**
- Money first: amounts are the largest type on any card, tabular numerals.
- One accent per screen, carried by the primary action and the active tab.
- Status colours are fixed across every theme so everyone reads them alike.
- Surfaces are styled through two helpers only: raised (cards, buttons, chips) and inset (fields, selected or pressed).
- Motion is small and damped: presses sink 2–3% and settle without bounce.

## Colors

A cool, neutral ground with one deep teal accent; everything else is ink and status.

### Primary
- **Ledger Teal** (#0F766E): the primary button, active tab pill, links, selected chips and focus rings in light mode. In dark mode it lifts to **Ledger Teal Night** (#3CC4B4). The person may replace the accent with any hue from the colour bar or a palette; roles stay the same.
- **Ledger Teal Deep** (#0B524D): text on teal-mist tints, pressed accent text.
- **Ledger Teal Mist** (#DDF1EE): selected chips, own chat bubbles, reply quotes, soft highlights.

### Neutral
- **Morning Paper** (#EEF2F6): light ground behind everything.
- **Night Ink Ground** (#0D1117): dark ground.
- **Ink** (#14171B) / **Paper Ink** (#EEF0F2): running text in light / dark.
- **Ink Muted** (#4A525C) and **Ink Faint** (#727B86): secondary lines and captions only; never body copy.

### Status
Draft (#7B8490), Submitted (#3B7DD8), Under review (#8B6CD8), Approved (#2E9E62), Rejected (#D9534F), Needs info (#E08A2E), Unpaid (#C9962B), Paid (#169C8C). Shown as a pill: a dot plus label on a tint of the same hue.

### Named Rules
**The Fixed Status Rule.** Status colours never follow the theme, accent or palette. In dark mode only their label is lifted toward white (40%) so it reads; the hue stays.
**The Base Decides Rule.** With a palette on, light or dark comes from the palette's base colour (dark when its luminance is below 0.2), not from the mode setting. Background washes are tinted from the base so a dark palette never gets a bright wash behind light text.

## Typography

**Display Font:** the platform sans (Roboto on Android, the system UI font on the web)
**Body Font:** the same family

**Character:** one family, weight does the work. Heavy (800) for amounts and titles, regular for reading, semibold for labels.

### Hierarchy
- **Display** (800, 30px, -0.5px tracking): the big number on a hero card ("2 expenses", totals).
- **Title** (800, 20–28px): screen titles and thread amounts.
- **Headline** (800, 17px): card headings.
- **Body** (400, 15–16px): message text, list titles, form values.
- **Label** (600, 12–13px): field labels, chip text, captions. Sentence case, never uppercase-tracked.

### Named Rules
**The Number Is The Headline Rule.** On any card that carries money, the amount is the largest thing on it. A label goes under the number, never above it.

## Layout

Single column on phones with a 16px gutter; content caps at 960px wide on larger screens, forms at 640px. Tablets and desktop web switch the bottom tab bar to a 240px left sidebar at 768px and wider. Spacing steps in multiples of 4 (4, 8, 12, 16, 24); groups sit 8–12px apart inside a card and cards 12–16px apart. The channel feed reads bottom-up like a chat, newest at the bottom, with the composer pinned above the keyboard.

## Elevation & Depth

Depth comes from the chosen style, applied through the two surface helpers.

### Shadow Vocabulary
- **Glass pane** (`box-shadow: inset 0 1px 0 <edge>, 0 6px 24px rgba(31,41,80,0.14)` plus `backdrop-filter: blur(18px) saturate(160%)` on web): the default card. A translucent fill (white 52% light, white 8% dark) and a bright top edge.
- **Neumorphic pair** (`6px 6px 12px <shadow>, -6px -6px 12px <highlight>`): Neumorphism only; cards are the ground colour.
- **Material elevation** (`0 1px 4px rgba(0,0,0,0.20), 0 2px 6px rgba(0,0,0,0.12)`): Material only.
- Minimalism, Flat and Bento are shadowless: tone steps and hairline borders separate surfaces.

### Named Rules
**The Moving Field Rule.** Glass needs something to frost: three soft colour fields drift on 9–14s loops behind the content (radial gradients on phones, blurred discs on web). They are off when the system asks for reduced motion.

## Shapes

Gently rounded throughout: 10px small, 14px controls, 20px cards, full pills for chips and tabs. Each style sets its own base radius (Flat 6px, Minimalism 8px, Material 12px, Skeuomorphism 12px, Neumorphism 18px, Glassmorphism 20px, Bento 24px) and the scale follows it. Avatars and status dots are circles. Images sit in 14px rounded frames.

## Components

### Buttons
- **Shape:** 14px radius (follows the style's scale), 52px tall, 40px when small.
- **Primary:** accent fill, white text, bold 15px label with an optional leading icon.
- **Ghost:** raised surface in the style, accent text.
- **Pressed:** springs to 97–99% scale and switches to the inset surface; Material adds an Android ripple.
- **Disabled:** 45% opacity.

### Chips
- **Style:** pill, raised surface, 12–13px semibold label, optional 14px icon.
- **State:** selected chips switch to the inset surface with a check icon and accent text.

### Cards / Containers
- **Corner Style:** 20px (style-dependent).
- **Background:** the style's card token (translucent on Glass).
- **Shadow Strategy:** see Elevation & Depth.
- **Border:** 1px glass edge on Glass; a status-tinted full border on thread rows.
- **Internal Padding:** 16px.

### Inputs / Fields
- **Style:** inset surface, 14px radius, 52px tall, leading 18px icon in muted ink.
- **Focus:** 1.5px accent border.

### Navigation
- **Phones:** a floating bar with a 24px radius at the bottom; the active tab grows into an accent pill with icon and label, and the pill flows to the new tab with a damped spring.
- **Wide screens:** a left sidebar with the wordmark on top.

### Status pill
A 6px dot plus a 12px bold label on a tint of the status hue. The most-read component in the app; keep it identical everywhere.

### Chat composer
Pinned above the keyboard: a "Form" pill, an inset text field that accepts "lunch 400, taxi 600", and a round accent button that is the mic when empty and send when typed.

## Do's and Don'ts

### Do:
- **Do** style every surface through the raised and inset helpers so all seven styles keep working.
- **Do** make the amount the largest text on any money card.
- **Do** keep touch targets at least 44px.
- **Do** keep motion damped: press scale 0.97–0.99, no visible bounce, entrance travel 6px or less.

### Don't:
- **Don't** put a coloured bar down one side of a card; use a full tinted border or a tint.
- **Don't** put a small label above a heading or number; it goes underneath.
- **Don't** change status colours per theme.
- **Don't** add a string suffix to a colour token to make it translucent (`token + 'AA'`); tokens may already be rgba on Glass. Use a dedicated tint token.
