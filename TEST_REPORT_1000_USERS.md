# Test Report: 1000 Users

Date: 13 December 2026

## What was tested

- 1000 players, different usernames, one card each in every round.
- 30 rounds.
- Card price 10 ETB, platform fee 10%.
- The test uses the real card code and the real win check (`checkBingo`).
- It is a simulation on this computer. It did not use the live server or the live database.

## Round results

| Round | Pool | Fee | Winners | Each winner | Ball that ended it |
| --- | --- | --- | --- | --- | --- |
| 1 | 10,000 | 1,000 | 1 | 9,000.00 | 9 (14) |
| 2 | 10,000 | 1,000 | 1 | 9,000.00 | 8 (45) |
| 3 | 10,000 | 1,000 | 2 | 4,500.00 | 11 (56) |
| 4 | 10,000 | 1,000 | 1 | 9,000.00 | 9 (2) |
| 5 | 10,000 | 1,000 | 1 | 9,000.00 | 11 (60) |
| 6 | 10,000 | 1,000 | 1 | 9,000.00 | 13 (46) |

## Summary of 30 rounds

| Item | Value |
| --- | --- |
| Cards sold | 30,000 |
| Money in from cards | 300,000 ETB |
| Platform fee kept | 30,000 ETB |
| Prize paid to players | 270,000 ETB |
| Average winners per round | 1.47 |
| Most winners in one round | 4 |
| Rounds with a tie | 10 of 30 (33.3%) |
| Users who won at least once | 44 of 1000 (4.4%) |
| Biggest single payout | 9,000.00 ETB |
| Smallest single payout | 2,250.00 ETB |
| Average balls per round | 10.7 |

## What these numbers mean

1. **The game is fair on money.** 90% of the card money goes back to players. The house keeps 10%.
2. **A round ends fast with many players.** About 11 balls, not 75. Many cards finish early.
3. **Only a few players win.** With 1000 cards a round, usually 1 or 2 cards finish first. In 30 rounds, 44 users won once. The other 956 users won nothing.
4. **Ties are common.** One third of the rounds had a tie. The pot split correctly each time.
5. **A player needs luck.** One card in one round gives a small chance. More rounds give a better chance, but slowly.

## Note before you sell many cards

A player who pays 10 ETB and does not win for 30 rounds has lost 300 ETB. Check that your players understand this. The rules page should say that one round has one winner or a few winners, and the rest get nothing.

## Test data for the admin dashboard

I cannot write to your live database from this computer. There is no database address in this project folder.

I added a script that puts test data into the dashboard:

```
npm run seed:test
```

It adds:

| Dashboard item | Value after the script |
| --- | --- |
| Users | 1000 test users (`test-sim-0001` ...) |
| Finished games | 30 |
| Total deposits | 100,000 ETB |
| Pending withdrawals | 120 |

To remove all test data again:

```
npm run seed:test -- --clear
```

The script only touches rows it made itself. It never changes real users, real games or real money.

## What I did not check

- I did not run the game on the live server with real phones.
- I did not see the admin dashboard with the test data, because the live database is not reachable from here.
