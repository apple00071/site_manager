-- Add Date of Joining (date_of_joining) to users table
ALTER TABLE public.users
ADD COLUMN IF NOT EXISTS date_of_joining DATE;
