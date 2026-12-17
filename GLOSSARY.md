# Scrim finder

Lets league teams find practice matches: captains post availability, other captains offer a time, and an accepted offer becomes a booked scrim.

## Language

**Captain**:
A team member whose team role is captain or manager. Only a **Captain** of a current-season team acts in the scrim finder, on behalf of their team.
_Avoid_: leader, owner

**Scrim request**:
A team's standing offer to play a practice match, with an availability window, a map count and optional maps. It stays open until booked, withdrawn, or past its window.
_Avoid_: listing, ad, post

**Scrim offer**:
A **Captain**'s proposal to play another team's **Scrim request** at an exact time inside its window.
_Avoid_: bid, challenge

**Booked scrim**:
A **Scrim request** with one accepted **Scrim offer**, so it has a fixed time and two teams.
_Avoid_: match, fixture (a "match" is a league match)

**Scrim lifecycle**:
The allowed moves of a **Scrim request** and its **Scrim offers** (post, offer, accept, decline, withdraw, cancel) and who may make each, and when.

**Reopen**:
What happens when a **Booked scrim** is cancelled while its window is still running: the **Scrim request** goes back to open and the old offers stay declined. Once the window has ended it closes instead.
