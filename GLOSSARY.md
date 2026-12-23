# Cadence

An online course platform where learners buy courses, work through their lessons, and can ask for their money back.

## Refunds

**Refund Request**:
A learner's ask, in their own words, to get their money back for one course purchase. It is always in exactly one of three states: **Open**, **Approved** or **Declined**. A purchase can have several Refund Requests over time, but at most one **Open** at once, and none after one is **Approved**, so a purchase gets at most one **Refund**.
_Avoid_: Refund (for the ask itself), Cancellation, Reversal, Chargeback

**Refund**:
The return of money to a learner, created when their **Refund Request** is **Approved**. It is for the amount the learner paid for that purchase, never more. It is always in exactly one of three states: **Processing**, **Failed** or **Issued**. A Declined **Refund Request** produces no Refund.
_Avoid_: Reversal, Chargeback, Cancellation

**Platform Admin**:
A member of the platform's staff. Only a Platform Admin can review a **Refund Request**, moving it to **Approved** or **Declined**, and never one they made themselves.
_Avoid_: Admin (on its own, since it could also mean a **Team Admin**), Reviewer, Support, Staff, Super admin

### Refund Request states

**Open**:
The state of a **Refund Request** that no **Platform Admin** has reviewed yet. The learner keeps full access to the course while their request is Open.
_Avoid_: Requested, Pending, Waiting

**Approved**:
The state of a **Refund Request** that a **Platform Admin** accepted. It creates a **Refund** in **Processing** and ends the learner's access to the course at that moment. The learner's progress in the course is kept, not erased, and comes back if they buy the course again. For a **Team Licence**, its **Unclaimed** **Seats** are removed, and a **Platform Admin** cannot approve once any of its **Seats** is **Claimed**, even if it was claimed while the request was **Open**. It does not mean the money has reached the learner. It is final.
_Avoid_: Accepted, Completed, Refunded

**Declined**:
The state of a **Refund Request** that was turned down. The **Platform Admin** always gives the learner a reason. The learner keeps the course and gets no **Refund**. It is final: a learner who still wants their money makes a new **Refund Request**.
_Avoid_: Rejected, Denied

### Refund states

**Processing**:
The state of a **Refund** that has been started but not yet confirmed as sent.
_Avoid_: Pending, In progress

**Failed**:
The state of a **Refund** whose money could not be sent. It is never final: the same **Refund** is retried and goes back to **Processing**.
_Avoid_: Errored, Bounced

**Issued**:
The state of a **Refund** whose money has been sent back to the learner. A **Refund** only finishes here.
_Avoid_: Completed, Paid, Refunded

### Eligibility

**Refund Window**:
The 14 calendar days after a purchase, counted in whole days, during which a learner can make a **Refund Request**.
_Avoid_: Cancel window, Cooling-off period

**Refund Eligibility**:
Whether a learner can make a **Refund Request** for a purchase. They can only if they are inside the **Refund Window**, have watched under 2 hours of the course, have completed under half of its lessons, for a **Team Licence**, none of its **Seats** is **Claimed**, the purchase has no **Open** or **Approved** **Refund Request**, and the learner has never had a **Refund Request** **Approved** for that course, on any purchase. It is judged once, when the **Refund Request** is made, not again at review.
_Avoid_: Cancellation offer, Refundable

## Teams

**Team Admin**:
The member of a team who buys **Team Licences** for it and hands out their **Seats**. A Team Admin has no part in reviewing **Refund Requests**, not even for their own team's **Team Licences**.
_Avoid_: Admin (on its own, since it could also mean a **Platform Admin**), Owner, Manager, Team lead

**Team Licence**:
One purchase by a **Team Admin** of several **Seats** in one course, paid for together. A **Refund Request** on a Team Licence covers all of its Seats or none of them.
_Avoid_: Team purchase, Bulk purchase, Team License (American spelling)

**Seat**:
One place in a course, bought as part of a **Team Licence**. A Seat is always in exactly one of two states: **Unclaimed** or **Claimed**.
_Avoid_: Coupon, Code (for the Seat itself)

### Seat states

**Unclaimed**:
The state of a **Seat** whose code nobody has redeemed yet. It can still be claimed. A redeem that fails leaves it Unclaimed.
_Avoid_: Free, Available, Unused

**Claimed**:
The state of a **Seat** whose code someone has redeemed. From then on it belongs to the team, not to the person who claimed it. A Claimed Seat never becomes **Unclaimed** again.
_Avoid_: Redeemed, Used, Assigned
