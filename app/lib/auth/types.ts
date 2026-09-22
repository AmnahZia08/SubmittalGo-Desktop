export type CompanyStatus = "active" | "disabled";
export type UserStatus = "pending" | "active" | "revoked";
export type SessionRole = "user" | "admin";

export type Company = {
  id: string;
  name: string;
  seatLimit: number;
  status: CompanyStatus;
  createdAt: string;
  updatedAt: string;
};

export type User = {
  id: string;
  companyId: string;
  name: string;
  status: UserStatus;
  webauthnUserId: string;
  createdAt: string;
  updatedAt: string;
};

export type WebAuthnCredentialRecord = {
  id: string;
  userId: string;
  companyId: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[] | undefined;
  deviceType: string | null;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export type Invitation = {
  id: string;
  companyId: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
};

export type SessionRecord = {
  id: string;
  tokenHash: string;
  role: SessionRole;
  userId: string | null;
  companyId: string | null;
  expiresAt: string;
  createdAt: string;
};

export type AuthSession = {
  id: string;
  role: SessionRole;
  userId: string | null;
  companyId: string | null;
  userName: string | null;
  companyName: string | null;
  expiresAt: string;
};

export type CompanySummary = Company & {
  allocatedSeats: number;
  registeredSeats: number;
};

export type UserSummary = User & {
  hasActiveCredential: boolean;
  lastUsedAt: string | null;
  pendingInvitationExpiresAt: string | null;
};
