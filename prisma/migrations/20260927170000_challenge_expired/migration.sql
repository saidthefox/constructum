-- Law 31e (Amendment 15, payoff.v2): a contest screen that does not conclude in time EXPIRES.
-- Expiry is not a ruling: the folded status is a fourth value, not REJECTED with a marker, so the
-- projection can say what happened. Raids already carry EXPIRED (their status is plain text).
ALTER TYPE "ChallengeStatus" ADD VALUE 'EXPIRED';
