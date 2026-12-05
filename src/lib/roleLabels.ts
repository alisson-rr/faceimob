import type { AppRole } from "@/contexts/AuthContext";

/** Nome de cada papel na tela (seletor de papel e rodapé do menu). */
export const roleLabels: Record<AppRole, string> = {
  admin: 'Administrador',
  partner: 'Sócio',
  director: 'Diretor',
  manager: 'Gerente',
  broker: 'Corretor',
  cca: 'CCA',
  sdr: 'SDR',
  marketing: 'Marketing',
};
