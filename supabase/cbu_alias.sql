-- CBU o alias para pagos, en el perfil de cada empleado (obligatorio al crear uno nuevo)
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS cbu_alias text;
