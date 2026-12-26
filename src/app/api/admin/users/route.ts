import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import crypto from 'crypto';
import { NotificationService } from '@/lib/notificationService';
import { getAuthUser, createAuthenticatedClient, supabaseAdmin } from '@/lib/supabase-server';
import { sendCustomWhatsAppNotification } from '@/lib/whatsapp';
import { verifyPermission } from '@/lib/rbac';
import { PERMISSION_NODES } from '@/lib/rbac-constants';
import { getActiveBranch, canAccessBranch } from '@/lib/branch-helper';
import { isSuperAdminUser } from '@/lib/branch-constants';

// Force dynamic rendering - never cache user data
export const dynamic = 'force-dynamic';
export const revalidate = 0;

// In-memory cache for users to protect Supabase DB from repeat queries (60s TTL)
let cachedUsersData: any[] | null = null;
let cacheTimestamp = 0;
const CACHE_TTL_MS = 60 * 1000;

export function invalidateUsersCache() {
  cachedUsersData = null;
  cacheTimestamp = 0;
}


const createUserSchema = z.object({
  email: z.string().email('Invalid email address'),
  username: z.string().min(3, 'Username must be at least 3 characters').regex(/^[a-zA-Z0-9_\.\-]+$/, 'Only letters, numbers, underscore, dot and hyphen allowed'),
  full_name: z.string().min(2, 'Full name must be at least 2 characters'),
  designation: z.string().min(2, 'Designation must be at least 2 characters').optional().nullable().or(z.literal('')),
  role: z.string().min(1, 'Role is required'), // Legacy field - now accepts any string
  role_id: z.string().uuid('Invalid role ID').optional().nullable(), // New role system
  password: z.string().min(6, 'Password must be at least 6 characters').optional().nullable().or(z.literal('')),
  phone_number: z.string().min(10, 'Phone number must be at least 10 digits').optional().nullable().or(z.literal('')),
  branch: z.enum(['Kukatpally', 'AS Rao Nagar']).optional().default('Kukatpally'),
  dob: z.string().optional().nullable().or(z.literal('')),
  date_of_joining: z.string().optional().nullable().or(z.literal('')),
  emergency_contact_number: z.string().optional().nullable().or(z.literal('')),
  blood_group: z.string().optional().nullable().or(z.literal('')),
  address: z.string().optional().nullable().or(z.literal('')),
});

function generateTemporaryPassword(): string {
  const raw = crypto.randomBytes(12).toString('base64').replace(/[^a-zA-Z0-9]/g, '');
  return raw.slice(0, 10);
}

const updateUserSchema = z.object({
  id: z.string().uuid('Invalid user ID'),
  email: z.string().email('Invalid email address'),
  username: z.string().min(3, 'Username must be at least 3 characters').regex(/^[a-zA-Z0-9_\.\-]+$/, 'Only letters, numbers, underscore, dot and hyphen allowed'),
  full_name: z.string().min(2, 'Full name must be at least 2 characters'),
  designation: z.string().min(2, 'Designation must be at least 2 characters').optional().nullable().or(z.literal('')),
  role: z.string().min(1, 'Role is required'), // Legacy field - now accepts any string
  role_id: z.string().uuid('Invalid role ID').optional().nullable(), // New role system
  password: z.string().min(6, 'Password must be at least 6 characters').optional().nullable().or(z.literal('')),
  phone_number: z.string().min(10, 'Phone number must be at least 10 digits').optional().nullable().or(z.literal('')),
  branch: z.enum(['Kukatpally', 'AS Rao Nagar']).optional(),
  dob: z.string().optional().nullable().or(z.literal('')),
  date_of_joining: z.string().optional().nullable().or(z.literal('')),
  emergency_contact_number: z.string().optional().nullable().or(z.literal('')),
  blood_group: z.string().optional().nullable().or(z.literal('')),
  address: z.string().optional().nullable().or(z.literal('')),
});

// GET handler for fetching users
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const roleFilter = searchParams.get('role');
    const idFilter = searchParams.get('id');

    const { user, role: userRole, error: userAuthError } = await getAuthUser();

    if (userAuthError || !user) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    // Check if user is admin
    const isAdmin = user.isAdmin;

    if (user.role === 'client') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Fetch individual user if ID is provided
    if (idFilter) {
      const [usersViewPerm, payrollViewPerm] = await Promise.all([
        verifyPermission(user, PERMISSION_NODES.USERS_VIEW),
        verifyPermission(user, PERMISSION_NODES.PAYROLL_VIEW),
      ]);
      if (!isAdmin && idFilter !== user.id && !usersViewPerm.allowed) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }

      const { data, error } = await supabaseAdmin
        .from('users')
        .select(`*, roles(id, name), employee_salary_profiles(*)`)
        .eq('id', idFilter)
        .single();

      if (error) {
        console.error('Error fetching single user:', error);
        return NextResponse.json({ error: 'User not found' }, { status: 404 });
      }

      if (!canAccessBranch(user, data.branch)) {
        return NextResponse.json({ error: 'Forbidden: User belongs to another branch' }, { status: 403 });
      }

      const canViewSalary = isAdmin || idFilter === user.id || payrollViewPerm.allowed;
      // Fetch salary profile separately only if authorized
      const { data: salaryData } = canViewSalary
        ? await supabaseAdmin
            .from('employee_salary_profiles')
            .select('*')
            .eq('user_id', idFilter)
            .maybeSingle()
        : { data: null };

      let authJoiningDate = data.date_of_joining || data.user_metadata?.date_of_joining || '';
      if (!authJoiningDate) {
        try {
          const { data: authUserRes } = await supabaseAdmin.auth.admin.getUserById(idFilter);
          authJoiningDate = authUserRes?.user?.user_metadata?.date_of_joining || '';
        } catch (_) { }
      }

      const userWithSalary = {
        ...data,
        salary_profile: salaryData || null,
        branch: data.branch || 'Kukatpally',
        dob: data.dob || data.user_metadata?.dob || '',
        date_of_joining: authJoiningDate,
        emergency_contact_number: data.emergency_contact_number || data.user_metadata?.emergency_contact_number || '',
        blood_group: data.blood_group || data.user_metadata?.blood_group || '',
        address: data.address || data.user_metadata?.address || ''
      };

      return NextResponse.json(userWithSalary);
    }

    // Server-side in-memory cache check (60s TTL) to prevent hammering Supabase DB
    const includeInactive = searchParams.get('include_inactive') === 'true' || searchParams.get('all') === 'true';
    const now = Date.now();
    let allUsers = cachedUsersData;

    if (!allUsers || (now - cacheTimestamp) > CACHE_TTL_MS) {
      const { data: users, error } = await supabaseAdmin
        .from('users')
        .select('*, roles(id, name)')
        .neq('role', 'client')
        .order('created_at', { ascending: false });

      if (error) {
        console.error('Error fetching users from DB:', error);
        if (!allUsers) {
          return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 });
        }
      } else {
        cachedUsersData = (users || []).map((u: any) => ({
          ...u,
          branch: u.branch || 'Kukatpally',
          dob: u.dob || u.user_metadata?.dob || '',
          date_of_joining: u.date_of_joining || u.user_metadata?.date_of_joining || '',
          emergency_contact_number: u.emergency_contact_number || u.user_metadata?.emergency_contact_number || '',
          blood_group: u.blood_group || u.user_metadata?.blood_group || '',
          address: u.address || u.user_metadata?.address || '',
        }));
        cacheTimestamp = now;
        allUsers = cachedUsersData;
      }
    }

    let mappedUsers = [...(allUsers || [])];

    // Filter out inactive users unless explicitly requested
    if (!includeInactive) {
      mappedUsers = mappedUsers.filter((u: any) => u.is_active === null || u.is_active === undefined || u.is_active === true);
    }

    // Add role filter if provided
    if (roleFilter) {
      mappedUsers = mappedUsers.filter((u: any) => u.role === roleFilter);
    }

    // Branch filter
    const activeBranch = getActiveBranch(request, user);
    if (activeBranch !== 'all') {
      mappedUsers = mappedUsers.filter((u: any) => u.branch === activeBranch);
    }

    return NextResponse.json(mappedUsers);
  } catch (error) {
    console.error('Unexpected error in GET /api/admin/users:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { user, role: userRole, error: authError } = await getAuthUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const isAdmin = userRole === 'admin';
    const permCheck = await verifyPermission(user.id, PERMISSION_NODES.USERS_CREATE);

    if (!isAdmin && !permCheck.allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json();
    const parsed = createUserSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.format() },
        { status: 400 }
      );
    }

    const { email, username, full_name, designation, role, role_id, password, phone_number, branch, dob, date_of_joining, emergency_contact_number, blood_group, address } = parsed.data;

    const finalPassword =
      password && password.trim() !== ''
        ? password
        : generateTemporaryPassword();

    console.log('Creating user:', { email, full_name, role, branch });
    console.log('Service role key exists:', !!process.env.SUPABASE_SERVICE_ROLE_KEY);
    console.log('Supabase URL:', process.env.NEXT_PUBLIC_SUPABASE_URL);

    // Create auth user with admin client (service role key)
    try {
      const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
        email,
        password: finalPassword,
        email_confirm: true,
        user_metadata: {
          full_name,
          designation,
          role,
          username,
          dob: dob || null,
          date_of_joining: date_of_joining || null,
          branch: isAdmin ? (branch || 'Kukatpally') : (user.branch || 'Kukatpally'),



          emergency_contact_number: emergency_contact_number || null,
          blood_group: blood_group || null,
          address: address || null,
        },
      });

      if (authError) {
        console.error('Error creating auth user:', authError);
        console.error('Auth error details:', JSON.stringify(authError, null, 2));
        return NextResponse.json(
          { error: authError.message || 'Failed to create user', details: authError },
          { status: authError.status || 500 }
        );
      }

      if (!authData.user) {
        console.error('No user returned from auth creation');
        return NextResponse.json(
          { error: 'User was not created' },
          { status: 500 }
        );
      }

      console.log('Auth user created successfully:', authData.user.id);

      let hasUsername = true;
      try {
        const { error: unameErr } = await supabaseAdmin.from('users').select('username').limit(1);
        if (unameErr) hasUsername = false;
      } catch (_) { hasUsername = false; }

      // Normalize role to valid enum values for legacy field
      // The role_id field handles the actual role assignment
      const normalizedRole = role.toLowerCase() === 'admin' ? 'admin' : 'employee';

      const profile: any = {
        id: authData.user.id,
        email,
        full_name,
        designation,
        role: normalizedRole,
        role_id: role_id || null,
        dob: dob || null,
        date_of_joining: date_of_joining || null,
        phone_number: phone_number || null,

        emergency_contact_number: emergency_contact_number || null,
        blood_group: blood_group || null,
        address: address || null,



        branch: isAdmin ? (branch || 'Kukatpally') : (user.branch || 'Kukatpally'),

      };
      if (hasUsername) profile.username = username;

      let { error: profileError } = await supabaseAdmin
        .from('users')
        .upsert(profile, {
          onConflict: 'id'
        });

      // Fallback if branch column is not migrated yet in public.users
      if (profileError && profileError.code === '42703') {
        delete profile.branch;
        delete profile.dob;
        delete profile.date_of_joining;
        delete profile.emergency_contact_number;
        delete profile.blood_group;
        delete profile.address;
        const retry = await supabaseAdmin
          .from('users')
          .upsert(profile, {
            onConflict: 'id'
          });
        profileError = retry.error;
      }

      if (profileError) {
        console.error('Error creating user profile:', profileError);

        // Attempt to clean up the orphaned auth user
        try {
          await supabaseAdmin.auth.admin.deleteUser(authData.user.id);
          console.log('Cleaned up orphaned auth user after profile creation failure');
        } catch (cleanupError) {
          console.error('Failed to clean up auth user:', cleanupError);
        }

        return NextResponse.json(
          { error: profileError.message || 'Failed to create user profile' },
          { status: 500 }
        );
      }

      console.log('User profile created successfully');

      invalidateUsersCache();

      // Send welcome notification to new user
      try {
        await NotificationService.createNotification({
          userId: authData.user.id,
          title: 'Welcome to Apple Interior Manager',
          message: `Welcome ${full_name}! Your account has been created successfully. You can now access the system with your assigned role: ${role}.`,
          type: 'general',
          relatedId: authData.user.id,
          relatedType: 'user'
        });
        console.log('Welcome notification sent to new user:', authData.user.id);
      } catch (notificationError) {
        console.error('Failed to send welcome notification:', notificationError);
        // Don't fail the main operation if notification fails
      }

      // Send WhatsApp welcome message if phone number is available
      if (phone_number && phone_number.trim() !== '') {
        try {
          const origin =
            req.headers.get('origin') ||
            process.env.NEXT_PUBLIC_SITE_URL ||
            process.env.NEXT_PUBLIC_APP_URL ||
            'http://localhost:3000';

          const loginLink = `${origin}/login`;

          const whatsappMessage = `Welcome ${full_name}! Your account has been created successfully. Please find your temporary login details below:\n\nUsername: ${username}\nTemporary password: ${finalPassword}\nLogin link: ${loginLink}\n\nPlease log in and change your password from the Settings page.`;

          await sendCustomWhatsAppNotification(phone_number, whatsappMessage);
        } catch (whatsAppError) {
          console.error('Failed to send WhatsApp welcome message:', whatsAppError);
        }
      }

      // Send welcome email
      try {
        const origin =
          req.headers.get('origin') ||
          process.env.NEXT_PUBLIC_SITE_URL ||
          process.env.NEXT_PUBLIC_APP_URL ||
          'http://localhost:3000';
        const loginLink = `${origin}/login`;

        const { sendWelcomeEmail } = await import('@/lib/email');
        await sendWelcomeEmail(email, full_name, username, finalPassword, loginLink);
      } catch (emailError) {
        console.error('Failed to send welcome email:', emailError);
      }

      return NextResponse.json(
        {
          success: true,
          user: {
            id: authData.user.id,
            email: authData.user.email
          }
        },
        { status: 201 }
      );
    } catch (createError: any) {
      console.error('Exception during user creation:', createError);
      return NextResponse.json(
        { error: 'Failed to create user', details: createError.message },
        { status: 500 }
      );
    }
  } catch (err: any) {
    console.error('Unexpected error in POST handler:', err);
    return NextResponse.json(
      { error: 'An unexpected error occurred', details: err.message },
      { status: 500 }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const { user, role: userRole, error: authError } = await getAuthUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const isAdmin = userRole === 'admin';
    const permCheck = await verifyPermission(user.id, PERMISSION_NODES.USERS_EDIT);

    if (!isAdmin && !permCheck.allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json();

    // Force password change popup on next login/page open (for a specific user or all users)
    if (body && body.force_password_change === true && body.id) {
      if (body.id === 'all') {
        if (!user.isAdmin) {
          return NextResponse.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
        }
        let q = supabaseAdmin.from('users').update({ password_changed: false });
        if (!isSuperAdminUser(user) && user.branch) {
          q = q.eq('branch', user.branch);
        } else {
          q = q.not('id', 'is', null);
        }
        const { error: forceAllErr } = await q;
        if (forceAllErr) {
          return NextResponse.json({ error: forceAllErr.message || 'Failed to force password change' }, { status: 500 });
        }
        invalidateUsersCache();
        return NextResponse.json({ success: true });
      }

      const { data: targetUser } = await supabaseAdmin
        .from('users')
        .select('id, branch')
        .eq('id', body.id)
        .maybeSingle();
      if (!targetUser) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 });
      }
      if (!canAccessBranch(user, (targetUser as any).branch)) {
        return NextResponse.json({ error: 'Forbidden: User belongs to another branch' }, { status: 403 });
      }
      const { error: forceErr } = await supabaseAdmin
        .from('users')
        .update({ password_changed: false })
        .eq('id', body.id);
      if (forceErr) {
        return NextResponse.json({ error: forceErr.message || 'Failed to force password change' }, { status: 500 });
      }
      invalidateUsersCache();
      return NextResponse.json({ success: true });
    }

    // Check if this is a toggle active status request
    if (body && typeof body.is_active === 'boolean' && Object.keys(body).length === 2 && body.id) {
      const { id, is_active } = body;
      console.log('Toggling user active status:', { id, is_active });

      // Update public.users table
      const { error: profileError } = await supabaseAdmin
        .from('users')
        .update({ is_active })
        .eq('id', id);

      if (profileError) {
        console.error('Error toggling user active status in db:', profileError);
        return NextResponse.json({ error: profileError.message || 'Failed to toggle status' }, { status: 500 });
      }

      // Update ban_duration in Supabase Auth based on status (none = active, 876600h = banned)
      const ban_duration = is_active ? 'none' : '876600h';
      const { error: authUpdateError } = await supabaseAdmin.auth.admin.updateUserById(id, {
        ban_duration
      });

      if (authUpdateError) {
        console.error('Error updating auth ban status:', authUpdateError);
      }

      invalidateUsersCache();

      return NextResponse.json({ success: true, is_active });
    }

    const parsed = updateUserSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.format() },
        { status: 400 }
      );
    }

    const { id, email, username, full_name, designation, role, role_id, password, phone_number, branch, dob, date_of_joining, emergency_contact_number, blood_group, address } = parsed.data;

    const { data: targetUser } = await supabaseAdmin
      .from('users')
      .select('id, branch')
      .eq('id', id)
      .maybeSingle();
    if (!targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }
    if (!canAccessBranch(user, (targetUser as any).branch)) {
      return NextResponse.json({ error: 'Forbidden: User belongs to another branch' }, { status: 403 });
    }

    console.log('Updating user:', { id, email, full_name, role, role_id, branch });

    // Update user profile in database
    let hasUsername = true;
    try {
      const { error: unameErr } = await supabaseAdmin.from('users').select('username').limit(1);
      if (unameErr) hasUsername = false;
    } catch (_) { hasUsername = false; }

    // Normalize role to valid enum values for legacy field
    // The role_id field handles the actual role assignment
    const normalizedRole = role.toLowerCase() === 'admin' ? 'admin' : 'employee';

    const profileUpdate: any = {
      email,
      full_name,
      designation,
      role: normalizedRole,
      role_id: role_id || null,
      dob: dob || null,
      date_of_joining: date_of_joining || null,
      phone_number: phone_number || null,

      emergency_contact_number: emergency_contact_number || null,
      blood_group: blood_group || null,
      address: address || null,
    };
    if (hasUsername) profileUpdate.username = username;
    if (isAdmin && branch) profileUpdate.branch = branch;

    let { error: profileError } = await supabaseAdmin
      .from('users')
      .update(profileUpdate)
      .eq('id', id);

    // Fallback if optional columns are not migrated yet in public.users
    if (profileError && profileError.code === '42703') {
      delete profileUpdate.branch;
      delete profileUpdate.dob;
      delete profileUpdate.date_of_joining;
      delete profileUpdate.emergency_contact_number;
      delete profileUpdate.blood_group;
      delete profileUpdate.address;
      const retry = await supabaseAdmin
        .from('users')
        .update(profileUpdate)
        .eq('id', id);
      profileError = retry.error;
    }

    if (profileError) {
      console.error('Error updating user profile:', profileError);
      return NextResponse.json(
        { error: profileError.message || 'Failed to update user profile' },
        { status: 500 }
      );
    }

    // Update password if provided
    if (password && password.trim() !== '') {
      const { error: passwordError } = await supabaseAdmin.auth.admin.updateUserById(
        id,
        { password }
      );

      if (passwordError) {
        console.error('Error updating password:', passwordError);
        return NextResponse.json(
          { error: passwordError.message || 'Failed to update password' },
          { status: 500 }
        );
      }
      console.log('Password updated successfully');
    }

    // Update auth user metadata
    const metadataUpdate: any = {
      full_name,
      designation,
      role,
      phone_number: phone_number || null,

      emergency_contact_number: emergency_contact_number || null,
      blood_group: blood_group || null,
      address: address || null,
      username,
      dob: dob || null,
      date_of_joining: date_of_joining || null,
    };
    if (isAdmin && branch) metadataUpdate.branch = branch;

    const { error: metadataError } = await supabaseAdmin.auth.admin.updateUserById(
      id,
      {
        user_metadata: metadataUpdate,
      }
    );

    if (metadataError) {
      console.error('Error updating user metadata:', metadataError);
      // Don't fail the operation if metadata update fails
    }

    console.log('User updated successfully');

    return NextResponse.json(
      {
        success: true,
        message: 'User updated successfully'
      },
      { status: 200 }
    );
  } catch (err: any) {
    console.error('Unexpected error in PATCH handler:', err);
    return NextResponse.json(
      { error: 'An unexpected error occurred', details: err.message },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const id = body?.id as string | undefined;

    if (!id) {
      return NextResponse.json(
        { error: 'User ID is required' },
        { status: 400 }
      );
    }

    const { user, error: authError } = await getAuthUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Not authenticated' },
        { status: 401 }
      );
    }

    const isAdmin = user.isAdmin;
    const permCheck = await verifyPermission(user, PERMISSION_NODES.USERS_DELETE);

    if (!isAdmin && !permCheck.allowed) {
      return NextResponse.json(
        { error: 'Forbidden' },
        { status: 403 }
      );
    }

    const { data: targetUser } = await supabaseAdmin
      .from('users')
      .select('id, branch')
      .eq('id', id)
      .maybeSingle();
    if (!targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }
    if (!canAccessBranch(user, (targetUser as any).branch)) {
      return NextResponse.json({ error: 'Forbidden: User belongs to another branch' }, { status: 403 });
    }

    console.log('Soft-deleting user profile (disabling):', { id });

    // Soft delete by updating is_active to false to preserve historical data
    const { error: profileError } = await supabaseAdmin
      .from('users')
      .update({ is_active: false })
      .eq('id', id);

    if (profileError) {
      console.error('Error soft-deleting user profile:', profileError);
      return NextResponse.json(
        { error: profileError.message || 'Failed to soft-delete user profile' },
        { status: 500 }
      );
    }

    console.log('Banning auth user:', { id });

    // Ban the user in Supabase Auth for 100 years to prevent sign-ins while keeping data intact
    const { error: authUpdateError } = await supabaseAdmin.auth.admin.updateUserById(id, {
      ban_duration: '876600h', // 100 years
    });

    if (authUpdateError) {
      console.error('Error banning auth user:', authUpdateError);
      // We log but don't fail the request since database profile is already updated
    }

    console.log('User disabled successfully:', id);
    invalidateUsersCache();

    return NextResponse.json(
      {
        success: true,
        message: 'User disabled successfully',
      },
      { status: 200 }
    );
  } catch (err: any) {
    console.error('Unexpected error in DELETE handler:', err);
    return NextResponse.json(
      { error: 'An unexpected error occurred', details: err.message },
      { status: 500 }
    );
  }
}
