import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, supabaseAdmin } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';

// GET /api/rbac/permissions - List all available permissions
export async function GET(request: NextRequest) {
    try {
        const { user, error: authError } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        if (!user.isAdmin && !user.permissionCodes?.has('roles.view') && !user.permissionCodes?.has('roles.manage') && !user.permissionCodes?.has('users.manage_roles') && !user.permissionCodes?.has('users.view') && !user.permissionCodes?.has('*')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const { data: permissions, error } = await supabaseAdmin
            .from('permissions')
            .select('*')
            .order('module')
            .order('action');

        if (error) throw error;

        // Auto-seed missing permissions if not yet present in database
        const requiredPermDefs = [
            { code: 'popups.view', module: 'popups', action: 'view', description: 'View popups and recipient history' },
            { code: 'popups.manage', module: 'popups', action: 'manage', description: 'Create, toggle, and delete in-app popups' },
            { code: 'designs.daily_status', module: 'designs', action: 'daily_status', description: 'View & update daily design status tracker' },
            { code: 'designs.view_all', module: 'designs', action: 'view_all', description: 'View all designers projects in Design Status tracker (Lead Designer / View All)' },
            { code: 'designs.export', module: 'designs', action: 'export', description: 'Export design daily status to Excel and PDF' },
            { code: 'snags.view', module: 'snags', action: 'view', description: 'View assigned snags' },
            { code: 'snags.view_all', module: 'snags', action: 'view_all', description: 'View all snags across sites (not just assigned)' },
            { code: 'snags.create', module: 'snags', action: 'create', description: 'Create snags' },
            { code: 'snags.update', module: 'snags', action: 'update', description: 'Update snag details' },
            { code: 'snags.edit', module: 'snags', action: 'edit', description: 'Edit snags' },
            { code: 'snags.resolve', module: 'snags', action: 'resolve', description: 'Resolve snags' },
            { code: 'snags.verify', module: 'snags', action: 'verify', description: 'Verify resolved snags' },
            { code: 'boq.delivery', module: 'boq', action: 'delivery', description: 'Manage deliveries & upload bills/challans' },
            { code: 'boq.proposals', module: 'boq', action: 'proposals', description: 'Create & view client proposals' },
            { code: 'rate_card.view', module: 'crm', action: 'view', description: 'View rate card items' },
            { code: 'rate_card.manage', module: 'crm', action: 'manage', description: 'Create, update & deactivate rate card items' },
            { code: 'leads.create', module: 'crm', action: 'create_lead', description: 'Create and submit new marketing/sales leads' },
            { code: 'marketing.view', module: 'crm', action: 'view_marketing', description: 'View Marketing & Lead Acquisition dashboard' },
            { code: 'finance.view', module: 'finance', action: 'view', description: 'View finance overview and project financials' },
            { code: 'finance.create', module: 'finance', action: 'create', description: 'Record client payments' },
            { code: 'finance.edit', module: 'finance', action: 'edit', description: 'Edit client payments and project budgets' },
            { code: 'finance.delete', module: 'finance', action: 'delete', description: 'Delete client payments' },
            { code: 'finance.manage', module: 'finance', action: 'manage', description: 'Record, edit, and delete client payments' },
            { code: 'updates.view', module: 'updates', action: 'view', description: 'View project updates' },
            { code: 'updates.create', module: 'updates', action: 'create', description: 'Post project updates' },
            { code: 'updates.edit', module: 'updates', action: 'edit', description: 'Edit project updates' },
            { code: 'updates.delete', module: 'updates', action: 'delete', description: 'Delete project updates' },
            { code: 'requirements.view', module: 'projects', action: 'view_requirements', description: 'View Project Requirements' },
            { code: 'requirements.edit', module: 'projects', action: 'edit_requirements', description: 'Edit Project Requirements & notes' },
            { code: 'requirements.delete', module: 'projects', action: 'delete_requirements', description: 'Delete Project Requirements notes' },
            { code: 'reports.view', module: 'reports', action: 'view', description: 'View performance reports' },
            { code: 'reports.export', module: 'reports', action: 'export', description: 'Download & export performance reports' },
            { code: 'suppliers.view', module: 'vendors', action: 'view_suppliers', description: 'View suppliers list' },
            { code: 'suppliers.create', module: 'vendors', action: 'create_suppliers', description: 'Create suppliers' },
            { code: 'vendors.view', module: 'vendors', action: 'view', description: 'View vendors' },
            { code: 'vendors.create', module: 'vendors', action: 'create', description: 'Create vendors' },
            { code: 'vendors.edit', module: 'vendors', action: 'edit', description: 'Edit vendors and suppliers' },
            { code: 'vendors.delete', module: 'vendors', action: 'delete', description: 'Delete vendors and suppliers' },
            { code: 'tasks.view', module: 'tasks', action: 'view', description: 'View calendar tasks' },
            { code: 'tasks.create', module: 'tasks', action: 'create', description: 'Create calendar tasks' },
            { code: 'tasks.edit', module: 'tasks', action: 'edit', description: 'Edit and delete calendar tasks' },
            { code: 'tasks.bulk', module: 'tasks', action: 'bulk', description: 'Bulk manage tasks' },
            { code: 'payroll.config', module: 'payroll', action: 'config', description: 'Configure employee salary profiles' },
            { code: 'roles.view', module: 'users', action: 'view_roles', description: 'View RBAC roles and permissions' },
            { code: 'roles.manage', module: 'users', action: 'manage_roles', description: 'Manage RBAC roles and permissions' },
        ];

        const missingPerms = requiredPermDefs.filter(rp => !permissions?.some((p: any) => p.code === rp.code));

        if (missingPerms.length > 0 && permissions) {
            try {
                const { data: inserted } = await supabaseAdmin
                    .from('permissions')
                    .upsert(missingPerms, { onConflict: 'code' })
                    .select();
                if (inserted) {
                    permissions.push(...inserted);
                }
            } catch (seedErr) {
                console.warn('Could not auto-seed missing permissions:', seedErr);
            }
        }

        // Group permissions by module
        const groupedPermissions = permissions?.reduce((acc: any, perm: any) => {
            if (!acc[perm.module]) {
                acc[perm.module] = [];
            }
            acc[perm.module].push(perm);
            return acc;
        }, {});

        return NextResponse.json({
            permissions,
            grouped: groupedPermissions
        });
    } catch (error: any) {
        console.error('Error fetching permissions:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// POST /api/rbac/permissions - Insert a new permission (admin only)
export async function POST(request: NextRequest) {
    try {
        const { user, error: authError } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        if (!user.isAdmin && !user.permissionCodes?.has('roles.view') && !user.permissionCodes?.has('roles.manage') && !user.permissionCodes?.has('users.manage_roles') && !user.permissionCodes?.has('users.view') && !user.permissionCodes?.has('*')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        if (!user.isAdmin) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const body = await request.json();
        const { code, name, description, module, action } = body;
        if (!code || !name) {
            return NextResponse.json({ error: 'Missing required fields: code, name' }, { status: 400 });
        }

        // First check if already exists
        const { data: existing } = await supabaseAdmin
            .from('permissions')
            .select('*')
            .eq('code', code)
            .maybeSingle();

        if (existing) {
            return NextResponse.json({ permission: existing, already_exists: true });
        }

        // Build the insert object only with known columns
        const insertObj: any = { code };
        if (description) insertObj.description = description;
        if (module) insertObj.module = module;
        if (action) insertObj.action = action;

        const { data, error } = await supabaseAdmin
            .from('permissions')
            .insert(insertObj)
            .select()
            .single();

        if (error) {
            console.error('Permission insert error:', error);
            // Fallback: try with only code and description
            const { data: data2, error: error2 } = await supabaseAdmin
                .from('permissions')
                .insert({ code, description })
                .select()
                .single();
            if (error2) throw error2;
            return NextResponse.json({ permission: data2 });
        }

        return NextResponse.json({ permission: data });
    } catch (error: any) {
        console.error('Error inserting permission:', error);
        return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 });
    }
}
