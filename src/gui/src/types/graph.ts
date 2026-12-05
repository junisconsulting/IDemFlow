// TypeScript interfaces for Microsoft Graph API response shapes

/** Generic paged response envelope from Graph API */
export interface GraphPagedResponse<T> {
  "@odata.context"?: string;
  "@odata.count"?: number;
  "@odata.nextLink"?: string;
  value: T[];
}

/** Graph API error response body */
export interface GraphErrorResponse {
  error: {
    code: string;
    message: string;
    innerError?: {
      "request-id": string;
      date: string;
    };
  };
}

/** Raw user object shape from Graph API before mapping to AdminAccountUser */
export interface GraphUser {
  id: string;
  displayName: string;
  userPrincipalName: string;
  givenName: string | null;
  surname: string | null;
  accountEnabled: boolean;
  mail?: string | null;
  manager?: GraphUser | null;
}
