-- Amendment 17 Part P rider 1 (Law 30): a contest live on an act that falls with its entry concludes VOID in the same
-- ruling — its burn refunded, its screen's stakes returned, nothing decided. The folded status is a value of its own,
-- as EXPIRED is. Raids already carry it (their status is plain text). Additive: no existing row changes.
ALTER TYPE "ChallengeStatus" ADD VALUE 'VOID';
