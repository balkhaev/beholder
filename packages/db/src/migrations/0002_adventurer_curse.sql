ALTER TABLE adventurers ADD COLUMN is_cursed boolean NOT NULL DEFAULT false;

UPDATE adventurers
   SET is_cursed = true
 WHERE id = 3 AND name = 'Финн';
