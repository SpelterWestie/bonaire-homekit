---
description: Optional — analyse RF Navigator captures (rtl_433 / URH)
---
# Prompt 13 — RF analysis (optional)

## Read first

- `docs/REVERSE-ENGINEERING.md` §5

## Do

A. **Capture plan.** From my label photos and notes, list the likely frequencies and a capture plan: `rtl_433 -A`, URH recording settings, how many presses per button, and what notes to keep.

B. **Analysis.** From the outputs I paste, work out the modulation, timings and bit patterns; which fields repeat and which change; likely checksums; whether codes look fixed or rolling; and whether the Navigator broadcasts temperature periodically.

C. **`docs/RF.md`:** findings with confidence levels; whether (a) passive decoding as a sensor and (b) a transmit fallback are feasible; and the Australian regulatory points to check (ACMA LIPD class licence).

## Constraints

- Analysis only. Don't write transmit code unless I ask after reading `docs/RF.md`.
