import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, supabaseAdmin } from '@/lib/supabase-server';
import { isSuperAdminUser } from '@/lib/branch-constants';

// Force dynamic rendering and set cache control
export const dynamic = 'force-dynamic';
export const revalidate = 0;

// GET - Fetch notifications for current user
export async function GET(request: NextRequest) {
  try {
    // Get current user using lightweight authentication
    const { user, error: authError } = await getAuthUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Get query parameters
    const { searchParams } = new URL(request.url);
    const unreadOnly = searchParams.get('unread_only') === 'true';
    const limit = parseInt(searchParams.get('limit') || '50');

    // Build query
    let query = supabaseAdmin
      .from('notifications')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (unreadOnly) {
      query = query.eq('is_read', false);
    }

    const { data: notifications, error } = await query;

    if (error) {
      console.error('Error fetching notifications:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // Filter out notifications from other branches for non-super-admin branch users
    if (user.branch && !isSuperAdminUser(user) && notifications && notifications.length > 0) {
      const projectIds = Array.from(new Set(
        notifications
          .filter((n: any) => n.related_type === 'project' && n.related_id)
          .map((n: any) => n.related_id)
      ));

      if (projectIds.length > 0) {
        const { data: projects } = await supabaseAdmin
          .from('projects')
          .select('id, branch, creator:users!created_by(branch)')
          .in('id', projectIds);

        const projectBranchMap = new Map<string, string>();
        projects?.forEach((p: any) => {
          projectBranchMap.set(p.id, p.branch || p.creator?.branch || 'Kukatpally');
        });

        const filteredNotifications = notifications.filter((n: any) => {
          if (n.related_type === 'project' && n.related_id) {
            const pBranch = projectBranchMap.get(n.related_id);
            if (pBranch && pBranch !== user.branch) {
              return false;
            }
          }
          return true;
        });

        return NextResponse.json(filteredNotifications);
      }
    }

    return NextResponse.json(notifications);
  } catch (error) {
    console.error('Error in GET /api/notifications:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// POST - Create a new notification (admin/system only)
export async function POST(request: NextRequest) {
  try {
    // Get current user using lightweight authentication
    const { user, error: authError } = await getAuthUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (!user.isAdmin) {
      return NextResponse.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    const body = await request.json();
    const { user_id, title, message, type, related_id, related_type } = body;

    if (!user_id || !title || !message || !type) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    // Use admin client to insert notification
    const { data: notification, error } = await supabaseAdmin
      .from('notifications')
      .insert({
        user_id,
        title,
        message,
        type,
        related_id: related_id || null,
        related_type: related_type || null,
      })
      .select()
      .single();

    if (error) {
      console.error('Error creating notification:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(notification);
  } catch (error) {
    console.error('Error in POST /api/notifications:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PATCH - Mark notification(s) as read/unread
export async function PATCH(request: NextRequest) {
  try {
    // Get current user using lightweight authentication
    const { user, error: authError } = await getAuthUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { notification_id, notification_ids, is_read } = body;

    if (is_read === undefined) {
      return NextResponse.json({ error: 'is_read field is required' }, { status: 400 });
    }

    let query = supabaseAdmin
      .from('notifications')
      .update({ is_read })
      .eq('user_id', user.id);

    if (notification_id) {
      // Mark single notification
      query = query.eq('id', notification_id);
    } else if (notification_ids && Array.isArray(notification_ids)) {
      // Mark multiple notifications
      query = query.in('id', notification_ids);
    } else {
      // Mark all notifications
      // No additional filter needed
    }

    const { data, error } = await query.select();

    if (error) {
      console.error('Error updating notifications:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(data);
  } catch (error) {
    console.error('Error in PATCH /api/notifications:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// DELETE - Delete notification(s)
export async function DELETE(request: NextRequest) {
  try {
    // Get current user using lightweight authentication
    const { user, error: authError } = await getAuthUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const notificationId = searchParams.get('id');

    if (!notificationId) {
      return NextResponse.json({ error: 'Notification ID is required' }, { status: 400 });
    }

    const { error } = await supabaseAdmin
      .from('notifications')
      .delete()
      .eq('id', notificationId)
      .eq('user_id', user.id);

    if (error) {
      console.error('Error deleting notification:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error in DELETE /api/notifications:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
