# Wizard Score Tracker

A score tracker for the Wizard trick-taking card game. It records each player's bid and tricks won for every round and works out the scores. It's plain HTML/CSS/JS with no dependencies or build step, and it runs offline. Data is saved in the browser's `localStorage`.

## Run it

- **On a computer:** open `index.html` in any modern browser.
- **On a phone (same Wi-Fi):** run `python3 -m http.server 8000` in this folder, then open `http://<your-computer's-IP>:8000` on the phone.
- **On a phone (anywhere):** host the folder on any static host (GitHub Pages, Netlify Drop, …), open it, then use *Share → Add to Home Screen* so it opens like an app.

Saved games stay in the browser they were played in. Each browser and device keeps its own copy.

## Features

- **Setup:** 2–8 players in seating order. Pick the first dealer or choose one at random. Recently used names appear as one-tap chips.
- **Game length:** defaults to the full game (60 cards ÷ players: 3 → 20 rounds, 4 → 15, 5 → 12, 6 → 10). You can shorten it.
- **Bidding:** a number pad goes through the players in bidding order (left of the dealer first, dealer last). A running total shows whether the table is over- or underbid.
- **Optional "no even bids" rule:** the dealer can't make the total bids equal the number of cards. The bid that isn't allowed is greyed out.
- **Tricks:** each player's bid is ringed on the pad, numbers that can't happen are dimmed, and the last player's tricks are filled in automatically. The round can only be scored once the tricks add up.
- **Trump reminder:** mark the round's trump. The options are the four Wizard suits, each a colored chip with a letter: **G**iants (yellow), **D**warves (red), **H**umans (blue) and **E**lves (green). There's also **W** for a Wizard turned up (you then pick the suit the dealer chose) and **N** for a Narr turned up (no trump). The final full round automatically has no trump.
- **Scoreboard:** shows every round's running total, bid/took, points and trump, with the leader highlighted. Tap any round to fix it and all totals are recalculated.
- **Graph:** a line graph of each player's running total after every round. Tap or drag on a phone, hover on a computer, or use the arrow keys to see everyone's score after a given round. Finished games in history show the graph too.
- **Undo:** reopen the last round, end a game early, or abandon it.
- **Results:** winner (ties handled), final standings, bid accuracy, best round, best streak, rematch (the first dealer moves one seat), and sharing or copying the results.
- **History:** finished games are kept on the home screen.
- **Mid-game changes:** rename players, change the number of rounds, toggle rules, or edit scoring. The default is 20 + 10 per trick for an exact bid, and −10 per trick off.
- **Extras:** the screen stays awake during a game (where supported). On desktop you can type numbers with the keyboard, move between players with ↑/↓, and press Enter to continue.

## Scoring

| Result     | Points                              |
|------------|-------------------------------------|
| Exact bid  | 20 + 10 × tricks won                |
| Missed bid | −10 × \|tricks won − bid\|          |

## Files

- `index.html`: page shell
- `styles.css`: all styling (mobile-first, dark theme)
- `app.js`: state, game rules, rendering and event handling. Scores are always worked out from the raw bids and tricks, so edits are never out of sync.
