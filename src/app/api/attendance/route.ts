import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin, getAuthUser } from '@/lib/supabase-server';
import { verifyPermission } from '@/lib/rbac';
import { PERMISSION_NODES } from '@/lib/rbac-constants';
import { getTodayDateString } from '@/lib/dateUtils';
import { NotificationService } from '@/lib/notificationService';
import { canAccessBranch, getActiveBranch } from '@/lib/branch-helper';

/**
 * GET: Fetch attendance logs
 * Employees: Only own logs
 * Admins: All logs
 */
export async function GET(request: NextRequest) {
    try {
        const userResult = await getAuthUser();
        if (!userResult.user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { searchParams } = new URL(request.url);
        const date = searchParams.get('date');
        const userId = searchParams.get('user_id');
        const latestOnly = searchParams.get('latest') === 'true';

        const { data: userData } = await supabaseAdmin.from('users').select('role').eq('id', userResult.user.id).single();
        const isAdmin = userData?.role === 'admin';

        // RBAC: Check attendance.view_all permission
        const viewAllCheck = await verifyPermission(userResult.user.id, PERMISSION_NODES.ATTENDANCE_VIEW_ALL);
        const canViewAll = isAdmin || viewAllCheck.allowed;

        // RBAC: Check attendance.view_appeals permission
        const viewAppealsCheck = await verifyPermission(userResult.user.id, PERMISSION_NODES.ATTENDANCE_VIEW_APPEALS);
        const canViewAppeals = isAdmin || viewAppealsCheck.allowed;

        // Check permission: Admins/ViewAll can view anything, employees can view THEIR OWN logs
        if (!canViewAll && userId && userId !== userResult.user.id) {
            const check = await verifyPermission(userResult.user.id, PERMISSION_NODES.ATTENDANCE_VIEW);
            if (!check.allowed) {
                return NextResponse.json({ error: check.message }, { status: 403 });
            }
        }

        let query = supabaseAdmin.from('attendance').select(`
            *,
            users (full_name, email)
        `);

        // Filter by user_id if employee (or if specifically requested by admin/view_all)
        if (!canViewAll) {
            query = query.eq('user_id', userResult.user.id);
        } else if (userId) {
            query = query.eq('user_id', userId);
        }

        if (date) {
            query = query.eq('date', date);
        }

        if (latestOnly) {
            // For latestOnly (widget), scope to the targeted user (only allow other userId if canViewAll + branch access)
            const targetUserId = canViewAll ? (userId || userResult.user.id) : userResult.user.id;
            if (canViewAll && userId && userId !== userResult.user.id) {
                const { data: targetUser } = await supabaseAdmin.from('users').select('branch').eq('id', userId).single();
                if (targetUser && !canAccessBranch(userResult.user, targetUser.branch)) {
                    return NextResponse.json({ error: 'Forbidden: Branch access denied' }, { status: 403 });
                }
            }

            // First check if there is an open record (check_out IS NULL) for this user
            const { data: openData } = await supabaseAdmin
                .from('attendance')
                .select(`
                    *,
                    users (full_name, email)
                `)
                .eq('user_id', targetUserId)
                .is('check_out', null)
                .order('date', { ascending: false })
                .order('check_in', { ascending: false })
                .limit(1);

            if (openData && openData.length > 0) {
                let responseData = openData;
                if (!canViewAppeals && openData) {
                    responseData = openData.map((row: any) => {
                        if (row.user_id !== userResult.user!.id) {
                            const { user_comments, admin_comments, ...rest } = row;
                            return rest;
                        }
                        return row;
                    });
                }
                return NextResponse.json(responseData);
            }

            query = query.eq('user_id', targetUserId).order('date', { ascending: false }).order('check_in', { ascending: false }).limit(1);
        } else {
            query = query.order('date', { ascending: false });
        }

        const { data, error } = await query;

        let responseData = data;

        // If user lacks view_appeals permission, sensitive fields are removed for other users' records
        if (!canViewAppeals && data) {
            responseData = data.map((row: any) => {
                if (row.user_id !== userResult.user!.id) {
                    const { user_comments, admin_comments, ...rest } = row;
                    return rest;
                }
                return row;
            });
        }

        // Branch filter for admin / supervisors viewing all logs
        const activeBranch = getActiveBranch(request, userResult.user);
        if (canViewAll && activeBranch !== 'all' && !latestOnly && Array.isArray(responseData)) {
            responseData = responseData.filter((row: any) => {
                if (row.branch) return row.branch === activeBranch;
                return (row.users?.branch || 'Kukatpally') === activeBranch;
            });
        }

        return NextResponse.json(responseData);
    } catch (error: any) {
        console.error('Unexpected error in GET /api/attendance:', error);
        return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 });
    }
}

/**
 * POST: Punch In / Punch Out
 */
export async function POST(request: NextRequest) {
    try {
        const userResult = await getAuthUser();
        if (!userResult.user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json();
        const action = body.action; // 'punch_in' or 'punch_out'
        const { latitude, longitude, date, check_out_time } = body;
        if (typeof latitude === 'number' && typeof longitude === 'number' && Math.abs(latitude) < 0.0001 && Math.abs(longitude) < 0.0001) {
            return NextResponse.json({ error: 'Invalid GPS coordinates (0, 0) detected. Please provide valid location.' }, { status: 400 });
        }
        const today = getTodayDateString();

        // Permission check
        const check = await verifyPermission(userResult.user.id, PERMISSION_NODES.ATTENDANCE_LOG);
        if (!check.allowed) {
            return NextResponse.json({ error: check.message }, { status: 403 });
        }

        if (action === 'punch_in') {
            // 1. Check if already punched in (any open record)
            const { data: openRecords } = await supabaseAdmin
                .from('attendance')
                .select('id, date')
                .eq('user_id', userResult.user.id)
                .is('check_out', null)
                .order('date', { ascending: false });

            if (openRecords && openRecords.length > 0) {
                const hasTodayOpen = openRecords.some((r: any) => r.date >= today);
                if (hasTodayOpen) {
                    return NextResponse.json({ error: 'You are already punched in. Please punch out first.' }, { status: 400 });
                } else {
                    // Auto-close past open records
                    for (const record of openRecords) {
                        const checkOutIST = `${record.date}T18:00:00+05:30`;
                        await supabaseAdmin
                            .from('attendance')
                            .update({
                                check_out: new Date(checkOutIST).toISOString(),
                                status: 'approved',
                                admin_comments: 'Auto-closed by system on next punch-in'
                            })
                            .eq('id', record.id);
                    }
                }
            }

            // 2. Check if already punched in or completed shift for TODAY
            const { data: existingToday } = await supabaseAdmin
                .from('attendance')
                .select('id, check_out')
                .eq('user_id', userResult.user.id)
                .eq('date', today)
                .order('check_in', { ascending: false })
                .limit(1)
                .maybeSingle();

            if (existingToday) {
                if (!existingToday.check_out) {
                    return NextResponse.json({ error: 'You are already punched in. Please punch out first.' }, { status: 400 });
                } else {
                    return NextResponse.json({ error: 'You have already completed a shift for today.' }, { status: 400 });
                }
            }

            const insertData: any = {
                user_id: userResult.user.id,
                date: today,
                check_in: new Date().toISOString(),
                check_in_latitude: latitude,
                check_in_longitude: longitude,
                status: 'approved',
                branch: userResult.user.branch || 'Kukatpally',
            };

            let { data, error } = await supabaseAdmin
                .from('attendance')
                .insert(insertData)
                .select()
                .single();

            // Fallback if branch column is not migrated yet in public.attendance
            if (error && error.code === '42703') {
                delete insertData.branch;
                const retry = await supabaseAdmin
                    .from('attendance')
                    .insert(insertData)
                    .select()
                    .single();
                data = retry.data;
                error = retry.error;
            }

            if (error) {
                console.error('Punch in error:', error);
                return NextResponse.json({ error: error.message }, { status: 500 });
            }
            return NextResponse.json(data);
        }

        if (action === 'punch_out') {
            // Find the most recent open record
            const { data: openRecord, error: findError } = await supabaseAdmin
                .from('attendance')
                .select('*')
                .eq('user_id', userResult.user.id)
                .is('check_out', null)
                .order('date', { ascending: false })
                .order('check_in', { ascending: false })
                .limit(1)
                .maybeSingle();

            if (findError) {
                console.error('Error finding open record:', findError);
                return NextResponse.json({ error: findError.message }, { status: 500 });
            }

            if (!openRecord) {
                return NextResponse.json({ error: 'No active punch-in found. Please punch in first.' }, { status: 400 });
            }

            const { data, error } = await supabaseAdmin
                .from('attendance')
                .update({
                    check_out: new Date().toISOString(),
                    check_out_latitude: latitude,
                    check_out_longitude: longitude,
                })
                .eq('id', openRecord.id)
                .select()
                .single();

            if (error) {
                console.error('Punch out error:', error);
                return NextResponse.json({ error: error.message }, { status: 500 });
            }

            // Auto-close any lingering older open records if any exist
            await supabaseAdmin
                .from('attendance')
                .update({
                    check_out: new Date().toISOString(),
                    status: 'approved',
                    admin_comments: 'Auto-closed on punch out'
                })
                .eq('user_id', userResult.user.id)
                .is('check_out', null)
                .neq('id', openRecord.id);

            return NextResponse.json(data);
        }


        return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    } catch (error: any) {
        console.error('Unexpected error in POST /api/attendance:', error);
        return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 });
    }
}

/**
 * PATCH: Admin approval of attendance
 */
export async function PATCH(request: NextRequest) {
    try {
        const userResult = await getAuthUser();
        if (!userResult.user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        // Verify Admin/Approve permission
        const check = await verifyPermission(userResult.user.id, PERMISSION_NODES.ATTENDANCE_APPROVE);
        if (!check.allowed) {
            return NextResponse.json({ error: check.message }, { status: 403 });
        }

        const body = await request.json();
        const { id, status, admin_comments, check_in, check_out } = body;

        if (!['approved', 'rejected'].includes(status)) {
            return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
        }

        const { data: existingAtt } = await supabaseAdmin
            .from('attendance')
            .select('user_id, users:user_id(branch)')
            .eq('id', id)
            .single();
        if (!existingAtt) {
            return NextResponse.json({ error: 'Attendance record not found' }, { status: 404 });
        }
        if (!canAccessBranch(userResult.user, (existingAtt as any).users?.branch)) {
            return NextResponse.json({ error: 'Forbidden: Branch access denied' }, { status: 403 });
        }

        const updateData: any = {
            status,
            admin_comments,
            resolved_at: new Date().toISOString()
        };
        
        if (check_in) updateData.check_in = check_in;
        if (check_out) updateData.check_out = check_out;

        const { data, error } = await supabaseAdmin
            .from('attendance')
            .update(updateData)
            .eq('id', id)
            .select()
            .single();

        if (error) {
            console.error('Attendance approval error:', error);
            return NextResponse.json({ error: error.message }, { status: 500 });
        }

        // Notify Employee
        try {
            if (status === 'approved') {
                await NotificationService.notifyAttendanceApproved(data.user_id, data.date);
            } else if (status === 'rejected') {
                await NotificationService.notifyAttendanceRejected(data.user_id, data.date, admin_comments);
            }
        } catch (notifyError) {
            console.error('Failed to send attendance status notification:', notifyError);
        }

        return NextResponse.json(data);
    } catch (error: any) {
        console.error('Unexpected error in PATCH /api/attendance:', error);
        return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 });
    }
}
