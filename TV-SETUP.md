# Warehouse TV — setup

The screen is `tv.html`. It needs no Google sign-in: the TV holds a dashboard
key instead, and the page refreshes its numbers every minute and reloads itself
at 4 AM, so nobody on the floor has to touch it.

**The URL to open (once):**

```
https://fatpossumrecords.github.io/fat-possum-inventory/tv.html?key=<DASHBOARD_KEY>
```

After the first visit the key is remembered, but use the full URL in the
start-up settings below anyway.

Options you can add to the URL: `&d2cgoal=11:00&b2bgoal=14:00` (goals, 24-hour),
`&d2c=12:00&b2b=15:00` (deadlines),
`&bulk=5` (how many identical orders before the bulk-ship banner shows; default 4).
`tv.html?demo=1` shows made-up numbers; add `&at=14:30` to preview a time of day
and `&clear=orders` to see it with every order shipped.

**Going back to the old screen:** `tv-classic.html` is the dashboard exactly as it
was before "Next up" and the 11:00 / 2:00 goals. Change `tv.html` to
`tv-classic.html` in the TV's start URL (keep the `?key=…` part). It uses the same
key and the same live numbers, so you can switch either way at any time.

---

## Pick one way to run it

### A. Fire TV Stick / Google TV dongle (simplest, ~$40)
1. Plug it into the TV. In the TV's own settings, turn on **HDMI-CEC** so the
   stick wakes the TV, and set the TV's power-on input to that HDMI port.
2. Install **Fully Kiosk Browser** (free; Plus license ~$9 unlocks the extras).
3. In Fully: *Start URL* = the URL above, *Launch on Boot* = on,
   *Keep Screen On* = on, *Reload on network reconnect* = on.
4. Power cut → stick boots → Fully opens the dashboard. Nothing to log into.

### B. A Windows PC
1. **Auto sign-in:** run `netplwiz`, untick *Users must enter a user name and
   password*, enter the account's password once. (Use a local account just for
   the TV, not someone's personal login.)
2. **Never sleep:** Settings → System → Power → Screen and sleep → *Never*.
3. **Start the dashboard on login:** press `Win+R`, type `shell:startup`,
   and in that folder create a shortcut with this target:
   ```
   "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk --noerrdialogs --disable-session-crashed-bubble --app="https://fatpossumrecords.github.io/fat-possum-inventory/tv.html?key=<DASHBOARD_KEY>"
   ```
4. In the BIOS, set *Restore on AC power loss* = **Power On**, so it boots by
   itself after an outage.

### C. A Mac (e.g. an old Mac mini)
1. System Settings → Users & Groups → **Automatically log in as** the TV user.
2. System Settings → Lock Screen / Energy → never sleep, display never off;
   turn on **Start up automatically after a power failure**.
3. Login item: save this as `~/Library/LaunchAgents/com.fatpossum.tv.plist`
   and log out/in once:
   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0"><dict>
     <key>Label</key><string>com.fatpossum.tv</string>
     <key>ProgramArguments</key><array>
       <string>/Applications/Google Chrome.app/Contents/MacOS/Google Chrome</string>
       <string>--kiosk</string>
       <string>--noerrdialogs</string>
       <string>--disable-session-crashed-bubble</string>
       <string>--app=https://fatpossumrecords.github.io/fat-possum-inventory/tv.html?key=DASHBOARD_KEY</string>
     </array>
     <key>RunAtLoad</key><true/>
   </dict></plist>
   ```

To get out of Chrome kiosk mode: `Alt+F4` (Windows) or `Cmd+Q` (Mac).

## Mounting the TV vertically

The page switches to a tall layout by itself whenever the screen is taller
than it is wide: goals stacked, tiles three across, releases as a list. The
TV hangs on its side, but the **picture has to be rotated by whatever drives
it**, because the TV itself won't rotate the picture:

- **Windows / Mac:** Display settings → Orientation → Portrait (Mac:
  System Settings → Displays → Rotation 90°). Reliable.
- **Google TV / Fire TV / Roku:** these streamers always send a landscape
  picture. In Fully Kiosk try *Settings → Device Management → Screen
  Orientation → Portrait*; some boxes honor it, many ignore it. If yours
  ignores it, use a small PC (or an old laptop) instead.

Test before mounting: if the page shows the tall layout with text reading
the right way up, you're set.

---

## What the numbers mean

| Tile | Counts |
|---|---|
| To Ship | Ready to ship and not on any hold — same as Packiyo's "Orders to be Shipped" |
| UPS | To-ship orders on any UPS method, split into D2C and B2B underneath |
| International | To-ship orders tagged `international` |
| In Totes | To-ship orders already sitting in a tote |
| Shipped Today | Orders fulfilled since midnight Central |
| Pre-orders | Held orders with a SKU from an active campaign on the Pre-Orders page |
| On Hold | Every other held order (fraud, address, payment, operator, or a pre-order with no active campaign). Shows the oldest order numbers |
| Backorders | Not on hold but not ready to ship, almost always waiting on stock. Shows the oldest order numbers |

A tile at 0 drops off the screen and the others widen to fill the row.
Shipped Today always stays, even at 0.

**Can't-be-picked banner (red):** shows when a ready-to-ship order isn't ready
to pick in Packiyo (usually stock not in a pick bin), with the SKUs on the most
of those orders — same count as Packiyo's "Unpickable Orders".

The TV runs up to about 2 minutes behind Packiyo (it refreshes every minute,
and the Worker reuses its numbers for a minute), so on a busy stretch Shipped
Today and In Totes can trail Packiyo's dashboard by a few orders.

**D2C / B2B donuts:** shipped today vs. still to ship. An order is B2B when it
carries the `B2B` tag; everything else is D2C. The countdown is to the goal
(D2C 11:00, B2B 2:00), then to the deadline (12:00, 3:00), in Central time. "Next goal" breaks what's left into the coming half hour: the
orders left × (minutes to the next :00 or :30 ÷ minutes to the goal or deadline),
i.e. the share you'd need to ship by then at an even pace.

**Next up panel (weekdays 8:00–5:00):** one task at a time, with the one after it
under "Then". In order:

1. Orders still due today, D2C then B2B. Orders in the blue box and orders that
   can't be picked don't hold it up.
2. **Put away** anything in *Receiving* or an *AA* container. *Receiving
   (Unsellable)*, *Received Returns* and *Reship* are ignored.
3. **Replenish** pick bins, from the same math as the app's Replenishment page
   at its default settings, urgent bins first.
4. **Cycle count**, the section the Cycle Count page suggests. Shows until one
   count is finished that day, and not after 3:30.

3:00–3:30 is the UPS manifest reminder, and from 3:45 it's close-out (restock the
packstation, note low supplies, sweep). Those two are reminders on a timer: the TV
can't tell whether they were done. The rest clear by themselves: moved stock drops
off within a couple of minutes, new stock appears within about 30–45 minutes.

**Customer emails:** the number of open Keeping tickets that are unassigned or
assigned to the warehouse, never who or what they're about. It leads the panel
9:00–9:30, waits as a pink badge while orders are due, then comes ahead of putaway.
A ticket stops counting when it's closed, set to pending, or reassigned to someone
else. Counts run up to about 3 minutes behind.

**Goal met:** when the D2C or B2B queue reaches 0 before its deadline, that
goal is marked met for the rest of the day ("✅ Met at 11:42 AM", a check in the
donut, green border), even if more orders arrive later. Orders that come in
after that show in a blue box, "🆕 3 new since 11:42 — Ship when you're free",
which starts pulsing once it has been there an hour. The TV remembers this
across reloads and reboots; it resets at midnight.

After the deadline, only orders that reached Packiyo before it count against
the goal. If those are all shipped, the panel turns green ("✅ 12:00 orders
done") even if the goal was missed by a few minutes; if some are still waiting
it stays red ("Past deadline", Left = those orders). Either way, orders that arrived
after the deadline go in the blue box ("🆕 8 new since 12:00"), which pulses once
the oldest of them has waited an hour.

**Pre-order releases strip:** the next 4 active campaigns from the inventory
app's Pre-Orders page, soonest first, with how many held orders and units are
waiting on each (counted live from Packiyo the same way the Pre-Orders page
matches them, by SKU). Cards stay gray until release week, then pulse:
green within 7 days, yellow within 3 days, red on release day (and after it,
until the campaign is marked released on the Pre-Orders page). It steps aside whenever the bulk-ship or can't-be-picked banner is up. Releasing or archiving a campaign on the Pre-Orders page drops it here.

**Last action box (next to the clock):** the most recent pick into a tote or
shipment today, e.g. "Shipped #88752 at 1:47 PM — 2 min ago". It turns orange
after 30 minutes with nothing new. Packiyo's API records when items are picked
and shipped but not by whom, so it can't show a name.

**This-week banner (green, Fridays only):** items picked and shipments since
Monday 00:00, and where this week ranks among every week of the year by
shipment count ("3rd best week of 2026"). "Items picked" is the units on this
week's shipments. Voided shipments don't count. The first Friday of a new year
may read "ranking…" for a few minutes while it counts the past weeks. To
preview it any day, add `&week=1` to the TV URL.

**Bulk ship banner:** shows when at least 4 pickable orders (not in a tote yet)
have exactly the same contents — the kind of batch Packiyo's Bulk Ship can do.
