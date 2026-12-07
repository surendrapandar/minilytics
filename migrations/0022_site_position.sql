-- The order websites are shown in, set by dragging them on the all-websites page.
-- NULL (never arranged, or added since) sorts after the arranged ones, oldest first.
ALTER TABLE sites ADD COLUMN position INTEGER;
