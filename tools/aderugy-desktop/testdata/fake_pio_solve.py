#!/usr/bin/env python3
"""Fake PioSOLVER for the solve jobs (bridge/jobs.go): builds a tree from
add_line (calls and folds added, as Pio does), "solves" it with an
exploitability that halves at every calc_results, writes the save.
FAKE_WAIT: seconds wait_for_solver takes (to test cancelling).
FAKE_EXPL: starting exploitability in chips (default 2.0)."""
import os, sys, time
END = None
RANKS, SUITS = "23456789TJQKA", "cdhs"
ORDER = []
for a in range(52):
    for b in range(a):
        hi, lo = (a // 4, a % 4), (b // 4, b % 4)
        ORDER.append(RANKS[hi[0]] + SUITS[hi[1]] + RANKS[lo[0]] + SUITS[lo[1]])
lines, board, ranges, stack = [], "", {}, 0
built, rake = False, "0 0"
expl = float(os.environ.get("FAKE_EXPL", "2.0"))

def out(*ls):
    for l in ls: sys.stdout.write(l + "\n")
def done():
    if END: out(END)
    sys.stdout.flush()

def streets_left():
    return {6: 3, 8: 2, 10: 1}[len(board)]

def all_ids():
    ids = {"r", "r:0"}
    for line in lines:
        oop = ip = 0; oop_acts = True; street = 0; nid = "r:0"; checked = False
        for n in line:
            mine, theirs = (oop, ip) if oop_acts else (ip, oop)
            if n > theirs:  # bet or raise
                tok = "b%d" % n; closes = False
            elif n == theirs and theirs > mine:  # call
                tok = "c"; closes = True
            else:  # check
                tok = "c"; closes = not oop_acts
            if theirs > mine:  # facing a bet: the fold exists too
                ids.add(nid + ":f"); ids.add(nid + ":c")
            if oop_acts: oop = n
            else: ip = n
            nid += ":" + tok; ids.add(nid)
            if tok.startswith("b"):
                ids.add(nid + ":f"); ids.add(nid + ":c")
            if closes:
                street += 1; oop_acts = True
            else:
                oop_acts = not oop_acts
    return sorted(ids)

out("PioSOLVER-fake 3.3.0 (solve)", "(c) nobody", "registered to someone@example.com"); sys.stdout.flush()
for raw in sys.stdin:
    line = raw.strip()
    if not line: continue
    cmd, *rest = line.split(" ", 1); arg = rest[0] if rest else ""
    if cmd == "exit": break
    if cmd == "set_end_string": out("set_end_string ok!"); END = arg; done(); continue
    if cmd == "show_hand_order": out(" ".join(ORDER))
    elif cmd == "set_range":
        who, *vals = arg.split()
        if len(vals) != 1326: out("ERROR: set_range needs 1326 values, got %d" % len(vals))
        else: ranges[who] = vals; out("set_range ok!")
    elif cmd == "set_board": board = arg; out("set_board ok!")
    elif cmd == "set_eff_stack": stack = int(arg); out("set_eff_stack ok!")
    elif cmd == "add_line":
        nums = [int(x) for x in arg.split()]
        if any(n > stack for n in nums): out("ERROR: line over the stack")
        else: lines.append(nums); out("add_line ok!")
    elif cmd == "clear_lines": lines = []; built = False; out("clear_lines ok!")
    elif cmd == "build_tree":
        if "OOP" not in ranges or "IP" not in ranges or not board: out("ERROR: set ranges and board first")
        else: built = True; out("build_tree ok!")
    elif cmd == "set_rake":
        if not built: out("ERROR: set_rake missing/incorrect tree")
        else: rake = arg; out("set_rake ok!")
    elif cmd == "show_all_lines": out(*all_ids())
    elif cmd == "go":
        out("go ok!"); done(); out("SOLVER: started"); sys.stdout.flush(); continue
    elif cmd == "wait_for_solver":
        time.sleep(float(os.environ.get("FAKE_WAIT", "0")))
        out("SOLVER: stopped (required accuracy reached)"); out("wait_for_solver ok!")
    elif cmd == "calc_results":
        expl /= 2
        out("EV OOP: 41.5", "EV IP: 46.5", "OOP's MES: 42.0", "IP's MES: 47.0", "Exploitable for: %g" % expl)
    elif cmd == "dump_tree":
        path = arg.rsplit(" ", 1)[0].strip('"')
        with open(path, "w") as f: f.write("fake save\nrake " + rake + "\n")
        out("dump_tree ok!")
    elif cmd == "show_node":
        out(arg, "ROOT", " ".join(board[i:i+2] for i in range(0, len(board), 2)) + " ", "0 0 88", "1 children", "flags: PIO_CFR")
    else: out(cmd + " ok!")
    done()
