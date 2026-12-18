export interface AuthUser {
  id: number;
  username: string;
  displayName: string | null;
  email: string | null;
  createdAt: string;
  permissions: string[];
  roles: string[];
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  user: AuthUser;
}
