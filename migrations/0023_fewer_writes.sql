-- D1 counts every index entry as a row written, so this index cost one write per new visitor (the free plan allows
-- 100,000 a day). Only payment webhooks used it; they now look the visitor up per site through the primary key.
DROP INDEX IF EXISTS visitors_id;
