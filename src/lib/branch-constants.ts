export const BRANCHES = ['Kukatpally', 'AS Rao Nagar'] as const;
export type Branch = typeof BRANCHES[number];
export type BranchFilter = 'all' | Branch;

export const DEFAULT_BRANCH: Branch = 'Kukatpally';

export function isValidBranch(val: any): val is Branch {
  return BRANCHES.includes(val);
}

export interface BranchDetails {
  name: Branch;
  city: string;
  phone: string;
  phoneDisplay: string;
  phones: string[];
  address: string;
  addressLine1: string;
  addressLine2: string;
  fullAddress: string;
  website: string;
  headerLocation: string;
}

export const BRANCH_DETAILS: Record<Branch, BranchDetails> = {
  'Kukatpally': {
    name: 'Kukatpally',
    city: 'Hyderabad',
    phone: '+91 9603 9603 37',
    phoneDisplay: '+91 9603 9603 37 · +91 91606 77899',
    phones: ['+91 9603 9603 37', '+91 91606 77899'],
    address: 'Maneesh Enclave, 1st floor, Bhagya Nagar Phase 3, Sreenivasa Nagar, Kukatpally, Hyderabad - 500085',
    addressLine1: 'Maneesh Enclave, 1st floor, Bhagya Nagar Phase 3,',
    addressLine2: 'Sreenivasa Nagar, Kukatpally, Hyderabad - 500085',
    fullAddress: 'Maneesh Enclave, 1st floor, Bhagya Nagar Phase 3, Sreenivasa Nagar, Kukatpally, Hyderabad, Telangana 500085',
    website: 'www.appleinteriors.in',
    headerLocation: 'Kukatpally, Hyderabad',
  },
  'AS Rao Nagar': {
    name: 'AS Rao Nagar',
    city: 'Secunderabad',
    phone: '+91 9912 368 368',
    phoneDisplay: '+91 9912 368 368 · +91 90100 94082',
    phones: ['+91 9912 368 368', '+91 90100 94082'],
    address: 'LIG-B-219, Anupuram Colony, AS Rao Nagar, Secunderabad, Telangana 500062',
    addressLine1: 'LIG-B-219, Anupuram Colony,',
    addressLine2: 'AS Rao Nagar, Secunderabad - 500062',
    fullAddress: 'LIG-B-219, Anupuram Colony, AS Rao Nagar, Secunderabad, Telangana 500062',
    website: 'www.appleinteriors.in',
    headerLocation: 'AS Rao Nagar, Secunderabad',
  },
};

export function getBranchDetails(branch?: string | null): BranchDetails {
  if (branch && isValidBranch(branch)) {
    return BRANCH_DETAILS[branch];
  }
  // Fallback to active logged-in branch from client environment
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem('active_branch');
      if (isValidBranch(saved)) {
        return BRANCH_DETAILS[saved];
      }
    } catch {}
    try {
      const match = document.cookie.match(/(?:^|;\s*)active_branch=([^;]+)/);
      if (match && match[1]) {
        const decoded = decodeURIComponent(match[1]);
        if (isValidBranch(decoded)) {
          return BRANCH_DETAILS[decoded];
        }
      }
    } catch {}
  }
  return BRANCH_DETAILS[DEFAULT_BRANCH];
}

/**
 * Resolves the appropriate branch for documents/reports/invoices/receipts:
 * 1. If admin/user has an active branch selected ('AS Rao Nagar' or 'Kukatpally', not 'all'), use it.
 * 2. If non-admin user is logged in, strictly enforce their assigned userBranch.
 * 3. If item/project/lead has an explicit valid branch ('AS Rao Nagar' or 'Kukatpally'), use it.
 * 4. Fallback to client localStorage/cookie or DEFAULT_BRANCH.
 */
export function resolveDocumentBranch(options?: {
  itemBranch?: string | null;
  currentBranch?: string | null;
  userBranch?: string | null;
  isAdmin?: boolean;
}): Branch {
  // 1. Explicit active branch selection (from admin top bar or employee locked branch)
  if (options?.currentBranch && options.currentBranch !== 'all' && isValidBranch(options.currentBranch)) {
    return options.currentBranch;
  }

  // 2. Non-admin users are strictly bound to their assigned branch
  if (options?.isAdmin === false && options?.userBranch && isValidBranch(options.userBranch)) {
    return options.userBranch;
  }

  // 3. Project or item explicit branch
  if (options?.itemBranch && isValidBranch(options.itemBranch)) {
    return options.itemBranch;
  }

  // 4. User branch
  if (options?.userBranch && isValidBranch(options.userBranch)) {
    return options.userBranch;
  }

  // 5. Client active_branch storage fallback
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem('active_branch');
      if (isValidBranch(saved)) return saved;
    } catch {}
    try {
      const match = document.cookie.match(/(?:^|;\s*)active_branch=([^;]+)/);
      if (match && match[1] && isValidBranch(decodeURIComponent(match[1]))) {
        return decodeURIComponent(match[1]) as Branch;
      }
    } catch {}
  }

  return DEFAULT_BRANCH;
}

/**
 * Resolves whether a user is a Super Admin based purely on role & designation.
 * - Real system admins have role strictly 'admin' (Aravind & Pavan).
 * - Changing 'Admin HR' to 'HR' keeps HR users scoped to their branch without admin privileges.
 */
export function isSuperAdminUser(user: any): boolean {
  if (!user) return false;

  const role = (
    user.role ||
    user.roles?.name ||
    user.user_metadata?.role ||
    ''
  ).trim().toLowerCase();

  const designation = (
    user.designation ||
    user.user_metadata?.designation ||
    ''
  ).trim().toLowerCase();

  // Role must be strictly 'admin' (not 'admin hr', 'hr', 'employee', etc.)
  if (role === 'admin') {
    return true;
  }

  // IT designation with admin privileges
  if (designation === 'it' && (user.isAdmin || role === 'admin')) {
    return true;
  }

  return false;
}
