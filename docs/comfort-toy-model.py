#!/usr/bin/env python3
"""Toy two-room model of the comfort loop in PLAN.md section 6.

Not a building model: just enough physics to see how the control law behaves.
The lounge holds the Navigator (the heater's own thermostat); the bedroom holds
the HomePod we want to control to. Run: python3 docs/comfort-toy-model.py

Rough findings (28 Nov 2026):
- Feed-forward on delta alone leaves the comfort room 0.4-1.1 C short, because
  the heater regulates slightly under its whole-degree setpoint.
- Adding the slow trim holds it within about 0.7 C, including a night case
  where the lounge zone is closed and the Navigator reads cold.
- If the rooms differ by more than the +3 C cap, the cap wins and the room falls
  short. Fix with zoning or by moving the Navigator, not more aggressive control.
- A 0.25 C hysteresis on the whole-degree rounding (29 Nov 2026) cuts setpoint
  changes when the outside temperature swings (try: --swing 3). It only applies
  with the trim on: without the trim it can hold the setpoint a degree low for
  good, because nothing removes the offset it leaves.
"""
import math

import sys

T_OUTSIDE = 8.0     # deg C (mean)
LOSS = 0.006        # per minute, each room to outside
COUPLING = 0.004    # per minute, between rooms
HYSTERESIS = 0.25   # deg C beyond the rounding half-degree before the setpoint moves


def round_half_up(x: float) -> int:
    return math.floor(x + 0.5)


def run(gain_lounge, gain_bed, target=21, cap_up=3, s_min=10, s_max=28,
        hours=24, trim_enabled=True, hysteresis=HYSTERESIS, swing=0.0):
    band = hysteresis if trim_enabled else 0.0     # the trim removes the offset a band leaves
    dt = 60.0                                  # 1-minute steps
    lounge = bed = 17.0
    setpoint, ema, trim = target, None, 0
    alpha = 1 - math.exp(-math.log(2) * dt / (20 * 60))  # 20-min half-life
    last_update = last_trim = -1e9
    heating = False
    history = []
    changes = 0
    for step in range(hours * 60):
        t = step * dt
        # Outside temperature with an optional daily swing, coldest at 4 am.
        outside = T_OUTSIDE - swing * math.cos(2 * math.pi * (step - 240) / 1440)
        nav = round(lounge)                    # Navigator reports whole degrees
        # Heater's own thermostat: 1 C hysteresis on the Navigator reading.
        if heating and nav >= setpoint:
            heating = False
        elif not heating and nav <= setpoint - 1:
            heating = True
        q = 1.0 if heating else 0.0
        lounge += gain_lounge * q - LOSS * (lounge - outside) + COUPLING * (bed - lounge)
        bed += gain_bed * q - LOSS * (bed - outside) + COUPLING * (lounge - bed)

        room = round(bed * 2) / 2              # HomePod reports 0.5 C steps
        delta = nav - room
        ema = delta if ema is None else ema + alpha * (delta - ema)

        if trim_enabled and t > 3600 and t - last_trim >= 1800:
            if room < target - 0.5:
                trim = min(trim + 1, 3)
            elif room > target + 0.5:
                trim = max(trim - 1, -3)
            last_trim = t

        if t - last_update >= 600:             # recompute at most every 10 min
            raw = target + ema + trim
            new = round_half_up(raw)
            new = max(s_min, min(s_max, new, target + cap_up))   # asymmetric bound
            # Hysteresis: hold while raw is within 0.5 + hysteresis of the current setpoint.
            if abs(new - setpoint) >= 1 and (band <= 0 or abs(raw - setpoint) > 0.5 + band):
                setpoint = new
                if t >= 6 * 3600:
                    changes += 1
            last_update = t

        assert setpoint <= target + cap_up and s_min <= setpoint <= s_max
        history.append((t / 3600, lounge, bed, setpoint))
    settled = [b for (h, _, b, _) in history if h > 6]
    return (min(settled), max(settled), sum(settled) / len(settled),
            sorted({s for *_, s in history}), changes)


SCENARIOS = [
    ("mild difference",                  dict(gain_lounge=0.10, gain_bed=0.085)),
    ("moderate difference",              dict(gain_lounge=0.10, gain_bed=0.075)),
    ("large difference (beyond the cap)", dict(gain_lounge=0.10, gain_bed=0.055)),
    ("night, lounge zone closed, 19 C",  dict(gain_lounge=0.01, gain_bed=0.09, target=19)),
]

if __name__ == "__main__":
    swing = float(sys.argv[sys.argv.index("--swing") + 1]) if "--swing" in sys.argv else 0.0
    hours = 72 if swing else 24
    for trim in (False, True):
        print(f"--- trim {'on' if trim else 'off'}" + (f", outside swing +/-{swing} C over {hours} h" if swing else ""))
        for name, kw in SCENARIOS:
            lo, hi, mean, used, changes = run(trim_enabled=trim, swing=swing, hours=hours, **kw)
            _, _, mean0, _, changes0 = run(trim_enabled=trim, swing=swing, hours=hours, hysteresis=0.0, **kw) \
                if swing else (0, 0, mean, 0, changes)
            extra = (f"  changes {changes}, without hysteresis {changes0} (mean {mean0:5.2f})"
                     if swing else "")
            print(f"{name:36s} comfort room {lo:5.2f}-{hi:5.2f} (mean {mean:5.2f})  setpoints {used}{extra}")
