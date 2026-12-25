import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { NotificationService } from '@/lib/notificationService';
import { sendCustomWhatsAppNotification } from '@/lib/whatsapp';
import { createNoCacheResponse } from '@/lib/apiHelpers';
import { getAuthUser, supabaseAdmin } from '@/lib/supabase-server';
import { verifyPermission } from '@/lib/rbac';
import { PERMISSION_NODES } from '@/lib/rbac-constants';
import { verifyProjectBranchAccess } from '@/lib/branch-helper';

// Force dynamic rendering - never cache design files
export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Validation schemas
const createDesignFileSchema = z.object({
  project_id: z.string().uuid(),
  file_name: z.string().min(1),
  file_url: z.string().min(1),
  file_type: z.string().min(1),
  category: z.string().min(1), // Required: Room category like "Kitchen", "Bedroom", etc.
  version_number: z.number().int().positive().optional().default(1),
});

const updateApprovalSchema = z.object({
  id: z.string().uuid(),
  approval_status: z.enum(['pending', 'approved', 'rejected', 'needs_changes']),
  admin_comments: z.string().optional(),
});

const addCommentSchema = z.object({
  design_file_id: z.string().uuid(),
  comment: z.string().min(1),
});

// GET - Fetch design files
export async function GET(request: NextRequest) {
  try {
    const { user, error: authError } = await getAuthUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const project_id = searchParams.get('project_id');

    if (!project_id) {
      return NextResponse.json({ error: 'project_id is required' }, { status: 400 });
    }

    const viewPerm = await verifyPermission(user, PERMISSION_NODES.DESIGNS_VIEW, project_id);
    if (!viewPerm.allowed) {
      return NextResponse.json({ error: viewPerm.message || 'Forbidden' }, { status: 403 });
    }
    const branchCheck = await verifyProjectBranchAccess(user, project_id);
    if (!branchCheck.allowed) {
      return NextResponse.json({ error: branchCheck.error }, { status: branchCheck.status });
    }

    // Fetch design files with user information and comments
    const { data: designs, error } = await supabaseAdmin
      .from('design_files')
      .select(`
        *,
        uploaded_by_user:users!design_files_uploaded_by_fkey(id, full_name, email),
        approved_by_user:users!design_files_approved_by_fkey(id, full_name, email),
        comments:design_comments(
          id,
          comment,
          x_percent,
          y_percent,
          linked_task_id,
          is_resolved,
          page_number,
          zoom_level,
          created_at,
          user:users!design_comments_user_id_fkey(id, full_name, email)
        )
      `)
      .eq('project_id', project_id)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Error fetching design files:', error);
      return NextResponse.json({ error: 'Failed to fetch design files' }, { status: 500 });
    }

    // Generate signed URLs for each design file to ensure access
    const transformedDesigns = await Promise.all((designs || []).map(async (design: any) => {
      if (design.file_url && design.file_url.includes('/storage/v1/object/public/design-files/')) {
        try {
          const path = design.file_url.split('/design-files/')[1];
          if (path) {
            const { data: signedData, error: signedError } = await supabaseAdmin.storage
              .from('design-files')
              .createSignedUrl(path, 3600); // 1 hour

            if (!signedError && signedData?.signedUrl) {
              return { ...design, file_url: signedData.signedUrl };
            }
          }
        } catch (signedErr) {
          console.error('Error signing URL for design:', design.id, signedErr);
        }
      }
      return design;
    }));

    return NextResponse.json({ designs: transformedDesigns });
  } catch (error) {
    console.error('Unexpected error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// POST - Create new design file (with version stacking)
export async function POST(request: NextRequest) {
  try {
    const { user, error: authError } = await getAuthUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const userId = user.id;
    const userFullName =
      user.user_metadata?.full_name ||
      user.app_metadata?.full_name ||
      user.email?.split('@')[0] ||
      'User';

    const body = await request.json();
    const parsed = createDesignFileSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid input', details: parsed.error.format() },
        { status: 400 }
      );
    }

    const { project_id, file_name, file_url, file_type, category } = parsed.data;

    const uploadPerm = await verifyPermission(user, PERMISSION_NODES.DESIGNS_UPLOAD, project_id);
    if (!uploadPerm.allowed) {
      return NextResponse.json({ error: uploadPerm.message || 'Forbidden' }, { status: 403 });
    }
    const branchCheck = await verifyProjectBranchAccess(user, project_id);
    if (!branchCheck.allowed) {
      return NextResponse.json({ error: branchCheck.error }, { status: branchCheck.status });
    }

    // P0: Check if any design in this category is frozen
    const { data: existingFrozen } = await supabaseAdmin
      .from('design_files')
      .select('is_frozen')
      .eq('project_id', project_id)
      .eq('category', category)
      .eq('is_frozen', true)
      .limit(1);

    if (existingFrozen && existingFrozen.length > 0) {
      return NextResponse.json(
        { error: `Cannot upload: "${category}" designs are frozen` },
        { status: 409 }
      );
    }

    // P0: Version stacking - check for existing design in same category
    const { data: existingDesign } = await supabaseAdmin
      .from('design_files')
      .select('id, version_number')
      .eq('project_id', project_id)
      .eq('category', category)
      .order('version_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    const newVersionNumber = existingDesign ? existingDesign.version_number + 1 : 1;
    const parentDesignId = existingDesign?.id || null;

    // If stacking, mark previous version as non-current
    if (parentDesignId) {
      await supabaseAdmin
        .from('design_files')
        .update({ is_current_approved: false })
        .eq('id', parentDesignId);
    }

    const { data: design, error } = await supabaseAdmin
      .from('design_files')
      .insert({
        project_id,
        file_name,
        file_url,
        file_type,
        category,
        version_number: newVersionNumber,
        parent_design_id: parentDesignId,
        uploaded_by: userId,
        approval_status: 'pending',
      })
      .select(`
        *,
        uploaded_by_user:users!design_files_uploaded_by_fkey(id, full_name, email),
        approved_by_user:users!design_files_approved_by_fkey(id, full_name, email)
      `)
      .single();

    if (error) {
      console.error('Error creating design file:', error);
      return NextResponse.json({ error: 'Failed to create design file' }, { status: 500 });
    }

    // Notify stakeholders of new design upload asynchronously (non-blocking for fast UI response)
    (async () => {
      try {
        const { data: projectData } = await supabaseAdmin
          .from('projects')
          .select('created_by, title, designer_id, site_supervisor_id')
          .eq('id', project_id)
          .single();

        if (projectData) {
          const [{ data: adminsData }, { data: membersData }] = await Promise.all([
            supabaseAdmin.from('users').select('id').eq('role', 'admin').eq('is_active', true),
            supabaseAdmin.from('project_members').select('user_id').eq('project_id', project_id)
          ]);

          const recipientIds = new Set<string>();
          if (adminsData) adminsData.forEach((admin: any) => recipientIds.add(admin.id));
          if (projectData.created_by) recipientIds.add(projectData.created_by);
          if (projectData.designer_id) recipientIds.add(projectData.designer_id);
          if (projectData.site_supervisor_id) recipientIds.add(projectData.site_supervisor_id);
          if (membersData) membersData.forEach((member: any) => recipientIds.add(member.user_id));

          recipientIds.delete(userId);

          // Parallel non-blocking notification delivery
          await Promise.allSettled(
            Array.from(recipientIds).map((recipientId) =>
              NotificationService.createNotification({
                userId: recipientId,
                title: 'New Design Uploaded',
                message: `${userFullName} uploaded "${file_name}" for project "${projectData.title}"`,
                type: 'design_uploaded',
                relatedId: project_id,
                relatedType: 'project',
                metadata: { designFileId: design.id }
              })
            )
          );
          console.log(`Design upload notification dispatched to ${recipientIds.size} stakeholders.`);
        }
      } catch (notificationError) {
        console.error('Failed to dispatch design upload notifications:', notificationError);
      }
    })();

    return NextResponse.json({ design }, { status: 201 });
  } catch (error) {
    console.error('Unexpected error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PATCH - Update design approval status (admin only)
export async function PATCH(request: NextRequest) {
  try {
    const { user, error: authError } = await getAuthUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Check if user is admin
    const userRole = (user.user_metadata?.role || user.app_metadata?.role || 'employee') as string;
    if (userRole !== 'admin') {
      return NextResponse.json({ error: 'Only admins can approve designs' }, { status: 403 });
    }

    const body = await request.json();
    const parsed = updateApprovalSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid input', details: parsed.error.format() },
        { status: 400 }
      );
    }

    const { id, approval_status, admin_comments } = parsed.data;

    // If approving, unset any previously approved design for this project
    if (approval_status === 'approved') {
      // Get the project_id for this design
      const { data: currentDesign } = await supabaseAdmin
        .from('design_files')
        .select('project_id')
        .eq('id', id)
        .single();

      if (currentDesign) {
        // Unset is_current_approved for all other designs in this project
        await supabaseAdmin
          .from('design_files')
          .update({ is_current_approved: false })
          .eq('project_id', currentDesign.project_id);
      }
    }

    const { data: design, error } = await supabaseAdmin
      .from('design_files')
      .update({
        approval_status,
        admin_comments,
        approved_by: user.id,
        approved_at: new Date().toISOString(),
        is_current_approved: approval_status === 'approved',
      })
      .eq('id', id)
      .select(`
        *,
        uploaded_by_user:users!design_files_uploaded_by_fkey(id, full_name, email),
        approved_by_user:users!design_files_approved_by_fkey(id, full_name, email)
      `)
      .single();

    if (error) {
      console.error('Error updating design approval:', error);
      return NextResponse.json({ error: 'Failed to update design approval' }, { status: 500 });
    }

    // Notify employee of approval/rejection
    try {
      if (design.uploaded_by_user && design.uploaded_by_user.id !== user.id) {
        const statusMessage = approval_status === 'approved' ? 'approved' :
          approval_status === 'rejected' ? 'rejected' :
            approval_status === 'needs_changes' ? 'needs changes' : approval_status;

        const message = admin_comments ?
          `Your design "${design.file_name}" has been ${statusMessage}. Admin comment: ${admin_comments}` :
          `Your design "${design.file_name}" has been ${statusMessage}`;

        await NotificationService.createNotification({
          userId: design.uploaded_by_user.id,
          title: `Design ${statusMessage.charAt(0).toUpperCase() + statusMessage.slice(1)}`,
          message: message,
          type: approval_status === 'approved' ? 'design_approved' : 'design_rejected',
          relatedId: design.project_id,
          relatedType: 'project',
          metadata: { designFileId: design.id }
        });
        console.log('Design approval notification sent to employee:', design.uploaded_by_user.id);
      }
    } catch (notificationError) {
      console.error('Failed to send design approval notification:', notificationError);
      // Don't fail the main operation if notification fails
    }

    return NextResponse.json({ design });
  } catch (error) {
    console.error('Unexpected error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// DELETE - Delete design file
export async function DELETE(request: NextRequest) {
  try {
    const { user, error: authError } = await getAuthUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const userId = user.id;
    const userRole = (user.user_metadata?.role || user.app_metadata?.role || 'employee') as string;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }

    // Check if user owns this design or is admin
    const { data: existingDesign, error: fetchError } = await supabaseAdmin
      .from('design_files')
      .select('uploaded_by')
      .eq('id', id)
      .single();

    if (fetchError || !existingDesign) {
      return NextResponse.json({ error: 'Design file not found' }, { status: 404 });
    }

    // Only allow deletion if user is the creator or is an admin
    if (existingDesign.uploaded_by !== userId && userRole !== 'admin') {
      return NextResponse.json({ error: 'Forbidden: You can only delete your own designs' }, { status: 403 });
    }

    const { error } = await supabaseAdmin
      .from('design_files')
      .delete()
      .eq('id', id);

    if (error) {
      console.error('Error deleting design file:', error);
      return NextResponse.json({ error: 'Failed to delete design file' }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Unexpected error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

