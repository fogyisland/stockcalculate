"""Quick sanity check for trading-hours logic. Run: python scripts/realtime_protocol_test.py"""
from datetime import datetime
from realtime_protocol import is_trading_time

cases = [
    # (datetime_naive_shanghai, expected, label)
    (datetime(2026, 8, 12, 9, 29), False, "9:29 weekday - before open"),
    (datetime(2026, 8, 12, 9, 30), True,  "9:30 weekday - open"),
    (datetime(2026, 8, 12, 11, 30), True,  "11:30 weekday - last minute morning"),
    (datetime(2026, 8, 12, 11, 31), False, "11:31 weekday - lunch"),
    (datetime(2026, 8, 12, 13, 0),  True,  "13:00 weekday - afternoon open"),
    (datetime(2026, 8, 12, 15, 0),  True,  "15:00 weekday - last minute"),
    (datetime(2026, 8, 12, 15, 1),  False, "15:01 weekday - close"),
    (datetime(2026, 8, 15, 10, 0), False, "Sat 10:00 - weekend"),
    (datetime(2026, 8, 16, 10, 0), False, "Sun 10:00 - weekend"),
]
fails = 0
for t, expected, label in cases:
    actual = is_trading_time(t)
    ok = actual == expected
    if not ok:
        fails += 1
    print(f"  {'PASS' if ok else 'FAIL'}  {label}: got {actual}, expected {expected}")
print(f"\n{len(cases) - fails}/{len(cases)} PASS")