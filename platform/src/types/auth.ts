export interface AuthUser {
  id: number;
  username: string;
  displayName: string | null;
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
