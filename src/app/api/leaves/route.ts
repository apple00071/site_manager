import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin, getAuthUser } from '@/lib/supabase-server';
import { verifyPermission } from '@/lib/rbac';
import { PERMISSION_NODES } from '@/lib/rbac-constants';
import { NotificationService } from '@/lib/notificationService';
import { canAccessBranch, getActiveBranch } from '@/lib/branch-helper';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    try {
        const { user, error: authError } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        if (!supabaseAdmin) {
            return NextResponse.json({ error: 'Database connection error' }, { status: 500 });
        }

        let query = supabaseAdmin
            .from('leaves')
            .select(`
                *,
                user:users!user_id(full_name, email, branch)
            `)
            .order('created_at', { ascending: false });

        // Check if user is admin
        const { data: userData } = await supabaseAdmin
            .from('users')
            .select('role')
            .eq('id', user.id)
            .single();

        const { searchParams } = new URL(request.url);
        const userIdFilter = searchParams.get('user_id');

        const isAdmin = userData?.role === 'admin';
        const hasManage = await verifyPermission(user.id, PERMISSION_NODES.LEAVES_MANAGE);
        const canViewAll = isAdmin || hasManage.allowed;

        if (!canViewAll) {
            query = query.eq('user_id', user.id);
        } else if (userIdFilter) {
            query = query.eq('user_id', userIdFilter);
        }

        const { data: leaves, error } = await query;

        if (error) throw error;

        const activeBranch = getActiveBranch(request, user);
        const filteredLeaves = activeBranch === 'all'
            ? (leaves || [])
            : (leaves || []).filter((l: any) => (l.user?.branch || 'Kukatpally') === activeBranch);

        return NextResponse.json({ leaves: filteredLeaves });
    } catch (error: any) {
        console.error('Error fetching leaves:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function POST(request: NextRequest) {
    try {
        const { user, error: authError } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const check = await verifyPermission(user.id, PERMISSION_NODES.LEAVES_APPLY);
        if (!check.allowed) {
            return NextResponse.json({ error: check.message }, { status: 403 });
        }

        const body = await request.json();
        const { leave_type, start_date, end_date, start_time, end_time, reason } = body;

        if (!leave_type || !start_date || !end_date || !reason) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        const { data: leave, error } = await supabaseAdmin
            .from('leaves')
            .insert({
                user_id: user.id,
                leave_type,
                start_date,
                end_date,
                start_time,
                end_time,
                reason,
                status: 'pending'
            })
            .select()
            .single();

        if (error) throw error;

        // Notify admins & HR
        try {
            const adminAndHrIds = await NotificationService.getAdminAndHrUserIds((user as any).branch || user.user_metadata?.branch);

            const { data: requester } = await supabaseAdmin
                .from('users')
                .select('full_name')
                .eq('id', user.id)
                .single();

            const requesterName = requester?.full_name || 'Unknown User';

            if (adminAndHrIds.length > 0) {
                await Promise.all(adminAndHrIds.map((adminId: string) =>
                    NotificationService.notifyLeaveCreated(
                        adminId,
                        leave_type,
                        start_date,
                        end_date,
                        requesterName,
                        start_time,
                        end_time
                    )
                ));
            }
        } catch (notifError) {
            console.error('Error sending leave notification:', notifError);
        }

        return NextResponse.json({ leave }, { status: 201 });
    } catch (error: any) {
        console.error('Error applying for leave:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function PATCH(request: NextRequest) {
    try {
        const { user, error: authError } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');

        if (!id) {
            return NextResponse.json({ error: 'Missing leave ID' }, { status: 400 });
        }

        const body = await request.json();
        const { status, admin_comment, leave_type } = body;

        // Fetch existing leave to check permissions and get data for notification
        const { data: existing, error: fetchError } = await supabaseAdmin
            .from('leaves')
            .select('*, user:users!user_id(branch)')
            .eq('id', id)
            .single();

        if (fetchError || !existing) {
            return NextResponse.json({ error: 'Leave request not found' }, { status: 404 });
        }

        if (!canAccessBranch(user, (existing as any).user?.branch)) {
            return NextResponse.json({ error: 'Forbidden: Branch access denied' }, { status: 403 });
        }

        const { data: userData } = await supabaseAdmin
            .from('users')
            .select('role')
            .eq('id', user.id)
            .single();

        const isAdmin = userData?.role === 'admin';
        const permApprove = await verifyPermission(user.id, PERMISSION_NODES.LEAVES_APPROVE);
        const permManage = await verifyPermission(user.id, PERMISSION_NODES.LEAVES_MANAGE);
        const canApprove = isAdmin || permApprove.allowed || permManage.allowed;

        if (!canApprove) {
            return NextResponse.json({ error: 'Forbidden: leaves.approve or leaves.manage required' }, { status: 403 });
        }

        const updateData: any = {
            status,
            admin_comment,
            approved_by: user.id,
            approved_at: new Date().toISOString()
        };

        if (leave_type) {
            updateData.leave_type = leave_type;
        }

        const { data: leave, error } = await supabaseAdmin
            .from('leaves')
            .update(updateData)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;

        // Notify user of status change
        try {
            if (status === 'approved') {
                await NotificationService.notifyLeaveApproved(
                    existing.user_id,
                    existing.leave_type,
                    existing.start_date,
                    existing.end_date,
                    existing.start_time,
                    existing.end_time
                );
            } else if (status === 'rejected') {
                await NotificationService.notifyLeaveRejected(
                    existing.user_id,
                    existing.leave_type,
                    existing.start_date,
                    existing.end_date,
                    existing.start_time,
                    existing.end_time
                );
            }
        } catch (notifError) {
            console.error('Error sending leave status update notification:', notifError);
        }

        return NextResponse.json({ leave });
    } catch (error: any) {
        console.error('Error updating leave status:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function DELETE(request: NextRequest) {
    try {
        const { user, error: authError } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');

        if (!id) {
            return NextResponse.json({ error: 'Missing leave ID' }, { status: 400 });
        }

        // Fetch existing leave to check ownership and status
        const { data: existing, error: fetchError } = await supabaseAdmin
            .from('leaves')
            .select('user_id, status, user:users!user_id(branch)')
            .eq('id', id)
            .single();

        if (fetchError || !existing) {
            return NextResponse.json({ error: 'Leave request not found' }, { status: 404 });
        }

        const isAdmin = user.isAdmin;
        if (isAdmin && !canAccessBranch(user, (existing as any).user?.branch)) {
            return NextResponse.json({ error: 'Forbidden: Branch access denied' }, { status: 403 });
        }

        // Only owners of pending leaves or admins can delete
        if (!isAdmin && (existing.user_id !== user.id || existing.status !== 'pending')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const { error } = await supabaseAdmin
            .from('leaves')
            .delete()
            .eq('id', id);

        if (error) throw error;

        return NextResponse.json({ success: true });
    } catch (error: any) {
        console.error('Error deleting leave request:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
