import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { NotificationService } from '@/lib/notificationService';
import { sendCustomWhatsAppNotification } from '@/lib/whatsapp';
import { supabaseAdmin, getAuthUser } from '@/lib/supabase-server';
import { createNoCacheResponse } from '@/lib/apiHelpers';
import { verifyPermission } from '@/lib/rbac';
import { PERMISSION_NODES } from '@/lib/rbac-constants';
import { attachProjectCodes, invalidateProjectCodeCache } from '@/lib/projectUtils';
import { getActiveBranch, canAccessBranch } from '@/lib/branch-helper';
import { isSuperAdminUser } from '@/lib/branch-constants';

// Optimize caching for projects API
export const dynamic = 'force-dynamic';
export const revalidate = 300; // 5 minutes cache

// Schema for project validation
const projectSchema = z.object({
  title: z.string().min(2, 'Title must be at least 2 characters'),
  description: z.string().optional().nullable(),
  status: z.enum(['pending', 'in_progress', 'completed']).default('pending'),
  customer_name: z.string().min(2, 'Customer name is required'),
  phone_number: z.string().min(10, 'Phone number is required'),
  alt_phone_number: z.string().optional().nullable(),
  address: z.string().min(5, 'Address is required'),
  property_type: z.string().optional().nullable(),
  apartment_name: z.string().optional().nullable(),
  block_number: z.string().optional().nullable(),
  flat_number: z.string().optional().nullable(),
  floor_number: z.string().optional().nullable(),
  area_sqft: z.string().optional().nullable(),
  start_date: z.string().min(1, 'Start date is required'),
  estimated_completion_date: z.string().min(1, 'Estimated completion date is required'),
  assigned_employee_id: z.string().min(1, 'Designer selection is required'),
  carpenter_name: z.string().optional().nullable(),
  carpenter_phone: z.string().optional().nullable(),
  electrician_name: z.string().optional().nullable(),
  electrician_phone: z.string().optional().nullable(),
  plumber_name: z.string().optional().nullable(),
  plumber_phone: z.string().optional().nullable(),
  painter_name: z.string().optional().nullable(),
  painter_phone: z.string().optional().nullable(),
  granite_worker_name: z.string().optional().nullable(),
  granite_worker_phone: z.string().optional().nullable(),
  glass_worker_name: z.string().optional().nullable(),
  glass_worker_phone: z.string().optional().nullable(),
  project_budget: z.string().optional().nullable(),
  requirements_pdf_url: z.string().optional().nullable(),
  project_notes: z.string().optional().nullable(),
  branch: z.enum(['Kukatpally', 'AS Rao Nagar']).optional(),
  created_by: z.string().uuid('Invalid user ID format').optional(),
});

function parseBudget(value: string | null | undefined): number | null {
  if (!value) return null;

  const raw = value.toString().trim();
  if (!raw) return null;

  // Normalize: remove commas and uppercase for suffix handling
  let normalized = raw.toUpperCase().replace(/,/g, '');

  // Handle formats like "15L" (15 lakhs)
  const lakhMatch = normalized.match(/^([0-9]+(?:\.[0-9]+)?)L$/);
  if (lakhMatch) {
    const num = parseFloat(lakhMatch[1]);
    if (isNaN(num)) return null;
    return num * 100000;
  }

  // Handle plain numbers like "1500000" or "1500000.50"
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(normalized)) {
    return null;
  }

  const num = parseFloat(normalized);
  if (isNaN(num)) return null;

  return num;
}

// GET handler for fetching projects
export async function GET(request: NextRequest) {
  try {
    console.log('🚀 Admin projects API called');
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get('id');

    console.log('📋 Request details:', {
      url: request.url,
      projectId,
      method: request.method
    });

    // Get current user using lightweight authentication
    const { user, error: authError } = await getAuthUser();
    if (authError || !user) {
      console.error('Authentication failed:', authError);
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const userId = user.id;
    const isAdmin = user.isAdmin;
    const targetUserId = searchParams.get('userId');

    // RBAC: Check projects.view_all permission using in-memory AuthUser (0 DB hits)
    const viewAllCheck = await verifyPermission(user, PERMISSION_NODES.PROJECTS_VIEW_ALL);
    const canViewAll = user.isAdmin || viewAllCheck.allowed;

    console.log(`Fetching projects for ${user.isAdmin ? 'admin' : 'user'}:`, user.email, { canViewAll });

    let projectsQuery = supabaseAdmin
      .from('projects')
      .select(`
        id, 
        title, 
        description,
        status, 
        workflow_stage,
        unified_status,
        start_date,
        estimated_completion_date,
        actual_completion_date,
        customer_name,
        phone_number,
        alt_phone_number,
        address,
        flat_number,
        block_number,
        apartment_name,
        property_type,
        area_sqft,
        floor_number,
        requirements_pdf_url,
        assigned_employee_id,
        carpenter_name,
        carpenter_phone,
        electrician_name,
        electrician_phone,
        plumber_name,
        plumber_phone,
        painter_name,
        painter_phone,
        granite_worker_name,
        granite_worker_phone,
        glass_worker_name,
        glass_worker_phone,
        project_budget,
        project_notes,
        created_at,
        updated_at,
        created_by,
        designer_id,
        site_supervisor_id,
        assigned_employee:assigned_employee_id(
          id,
          email,
          name:username,
          full_name,
          designation,
          branch
        ),
        designer:designer_id(
          id,
          email,
          username,
          full_name,
          branch
        ),
        site_supervisor:site_supervisor_id(
          id,
          email,
          username,
          full_name,
          branch
        ),
        creator:created_by(
          id,
          email,
          full_name,
          username,
          branch
        ),
        project_members(
          user_id,
          users:user_id(
            id,
            email,
            username,
            full_name,
            designation
          )
        )
      `);

    // If requesting a specific project, add ID filter
    if (projectId) {
      projectsQuery = projectsQuery.eq('id', projectId);
    }

    // If user doesn't have view_all permission, or if admin is filtering for a specific user
    if (!canViewAll || (canViewAll && targetUserId)) {
      const filterId = isAdmin ? targetUserId : userId;

      // Parallelize project_members and assigned projects into a single concurrent roundtrip
      const [memberResult, assignedResult] = await Promise.all([
        supabaseAdmin
          .from('project_members')
          .select('project_id')
          .eq('user_id', filterId),
        supabaseAdmin
          .from('projects')
          .select('id')
          .or(`assigned_employee_id.eq.${filterId},designer_id.eq.${filterId},site_supervisor_id.eq.${filterId}`)
      ]);

      if (memberResult.error) {
        console.error('Error fetching member projects:', memberResult.error.message);
        return NextResponse.json(
          { error: { message: 'Error fetching assigned projects', code: 'PROJECT_FETCH_ERROR' } },
          { status: 500 }
        );
      }

      const memberProjectIds = memberResult.data?.map((p: any) => p.project_id) || [];
      const directProjectIds = assignedResult.data?.map((p: any) => p.id) || [];

      // Combine all lists (remove duplicates)
      const allProjectIds = [...new Set([...memberProjectIds, ...directProjectIds])];

      if (allProjectIds.length === 0) {
        // User is not assigned to any projects
        return NextResponse.json([], { status: 200 });
      }

      // Filter projects by the ones the user has access to
      projectsQuery = projectsQuery.in('id', allProjectIds);
    }

    // Add ordering and execute the query
    let query = projectsQuery;
    if (!projectId) {
      query = query.order('created_at', { ascending: false });
    }

    const { data: projects, error } = projectId
      ? await query.single()
      : await query;

    console.log('Query result:', { projects, error, projectId });

    if (error) {
      console.error('Error fetching projects:', error);
      return NextResponse.json(
        { error: error.message || 'Error fetching projects', code: error.code || 'PROJECT_FETCH_ERROR' },
        { status: 500 }
      );
    }

    let responseData: any = projects;

    // RBAC: Check projects.view_budget permission using in-memory AuthUser (0 DB hits)
    const budgetCheck = await verifyPermission(user, PERMISSION_NODES.PROJECTS_VIEW_BUDGET);
    const canViewBudget = user.isAdmin || budgetCheck.allowed;

    if (!canViewBudget && projects) {
      if (Array.isArray(projects)) {
        responseData = projects.map((p: any) => {
          const { project_budget, ...rest } = p;
          return rest;
        });
      } else {
        const { project_budget, ...rest } = projects as any;
        responseData = rest;
      }
    }

    // Compute continuous sequential project codes (AI/PRJ/YY/01, AI/PRJ/YY/02...)
    responseData = await attachProjectCodes(responseData);

    // Apply branch filter for active or employee branch
    const activeBranch = getActiveBranch(request, user);
    if (projectId && responseData && !Array.isArray(responseData)) {
      if (!canAccessBranch(user, (responseData as any).branch || (responseData as any).creator?.branch)) {
        return NextResponse.json({ error: 'Forbidden: Branch access denied' }, { status: 403 });
      }
      try {
        if ((responseData as any).created_by && !(responseData as any).creator) {
          const { data: creatorRow } = await supabaseAdmin
            .from('users')
            .select('id, full_name, username, email')
            .eq('id', (responseData as any).created_by)
            .maybeSingle();
          if (creatorRow) (responseData as any).creator = creatorRow;
        }
        const { data: phaseHistory } = await supabaseAdmin
          .from('audit_logs')
          .select('id, action, actor_user_id, details, created_at')
          .eq('target_type', 'project')
          .eq('target_id', projectId)
          .eq('action', 'phase_change')
          .order('created_at', { ascending: false });
        const actorIds = Array.from(new Set((phaseHistory || []).map((e: any) => e.actor_user_id).filter(Boolean)));
        const { data: actorRows } = actorIds.length > 0
          ? await supabaseAdmin.from('users').select('id, full_name, username, email').in('id', actorIds)
          : { data: [] };
        const actorMap = new Map((actorRows || []).map((u: any) => [u.id, u]));
        (responseData as any).phase_history = (phaseHistory || []).map((e: any) => ({
          ...e,
          actor: e.actor_user_id ? (actorMap.get(e.actor_user_id) || null) : null,
        }));
      } catch (_) {
        (responseData as any).phase_history = [];
      }
    }
    if (activeBranch !== 'all' && !projectId && Array.isArray(responseData)) {
      responseData = responseData.filter((p: any) => {
        if (p.branch) return p.branch === activeBranch;
        if (p.creator?.branch) return p.creator.branch === activeBranch;
        if (p.assigned_employee?.branch) return p.assigned_employee.branch === activeBranch;
        if (p.designer?.branch) return p.designer.branch === activeBranch;
        if (p.site_supervisor?.branch) return p.site_supervisor.branch === activeBranch;
        const text = `${p.address || ''} ${p.title || ''} ${p.project_notes || ''}`.toLowerCase();
        if (text.includes(activeBranch.toLowerCase())) return true;
        if (activeBranch === 'Kukatpally') {
          return !text.includes('as rao nagar');
        }
        return false;
      });
    }

    return NextResponse.json(responseData);

  } catch (error) {
    console.error('Unexpected error in GET /api/admin/projects:', error);
    return NextResponse.json(
      { error: { message: 'Internal server error', code: 'INTERNAL_SERVER_ERROR' } },
      { status: 500 }
    );
  }
}

// POST handler for creating a new project
export async function POST(req: Request) {
  try {
    console.log('Creating new project...');

    // Get current user using lightweight authentication
    const { user, error: authError } = await getAuthUser();
    if (authError || !user) {
      console.error('Authentication failed:', authError);
      return NextResponse.json(
        { error: { message: 'Unauthorized', code: 'UNAUTHORIZED' } },
        { status: 401 }
      );
    }

    const userId = user.id;

    // RBAC: Check project.create permission using in-memory AuthUser (0 DB hits)
    const permResult = await verifyPermission(user, PERMISSION_NODES.PROJECTS_CREATE);
    if (!permResult.allowed) {
      return NextResponse.json(
        { error: { message: permResult.message, code: 'FORBIDDEN' } },
        { status: 403 }
      );
    }

    // Parse and validate the request body
    const body = await req.json();
    console.log('Request body:', body);

    const parsed = projectSchema.safeParse(body);

    if (!parsed.success) {
      console.error('Validation error:', parsed.error);
      return NextResponse.json(
        { error: { message: 'Invalid input', details: parsed.error.format() } },
        { status: 400 }
      );
    }

    if (!user) {
      return NextResponse.json(
        { error: { message: 'User not found' } },
        { status: 404 }
      );
    }

    const budget = parseBudget(parsed.data.project_budget);
    if (parsed.data.project_budget && budget === null) {
      return NextResponse.json(
        { error: { message: 'Invalid project budget format. Please use values like 1500000, 15,00,000, or 15L.' } },
        { status: 400 }
      );
    }

    // Prepare project data with all fields
    const projectData = {
      title: parsed.data.title,
      description: parsed.data.description,
      status: parsed.data.status,
      customer_name: parsed.data.customer_name,
      phone_number: parsed.data.phone_number,
      alt_phone_number: parsed.data.alt_phone_number || null,
      address: parsed.data.address,
      property_type: parsed.data.property_type || null,
      apartment_name: parsed.data.apartment_name || null,
      block_number: parsed.data.block_number || null,
      flat_number: parsed.data.flat_number || null,
      floor_number: parsed.data.floor_number || null,
      area_sqft: parsed.data.area_sqft ? parseFloat(parsed.data.area_sqft) : null,
      start_date: parsed.data.start_date,
      estimated_completion_date: parsed.data.estimated_completion_date,
      assigned_employee_id: parsed.data.assigned_employee_id,
      designer_id: parsed.data.assigned_employee_id,
      designer_assigned_at: parsed.data.assigned_employee_id ? new Date().toISOString() : null,
      carpenter_name: parsed.data.carpenter_name || null,
      carpenter_phone: parsed.data.carpenter_phone || null,
      electrician_name: parsed.data.electrician_name || null,
      electrician_phone: parsed.data.electrician_phone || null,
      plumber_name: parsed.data.plumber_name || null,
      plumber_phone: parsed.data.plumber_phone || null,
      painter_name: parsed.data.painter_name || null,
      painter_phone: parsed.data.painter_phone || null,
      granite_worker_name: parsed.data.granite_worker_name || null,
      granite_worker_phone: parsed.data.granite_worker_phone || null,
      glass_worker_name: parsed.data.glass_worker_name || null,
      glass_worker_phone: parsed.data.glass_worker_phone || null,
      project_budget: budget,
      requirements_pdf_url: parsed.data.requirements_pdf_url || null,
      project_notes: parsed.data.project_notes || null,
      created_by: userId,
      updated_by: userId,
    };

    const activeBranch = getActiveBranch(req as any, user);
    const branchToSave = (isSuperAdminUser(user) && (body as any).branch)
      ? (body as any).branch
      : (activeBranch !== 'all' ? activeBranch : (user.branch || 'Kukatpally'));
    (projectData as any).branch = branchToSave;

    // Insert the new project
    let { data: project, error: insertError } = await supabaseAdmin
      .from('projects')
      .insert([projectData])
      .select()
      .single();

    // Fallback if branch column is not migrated yet in public.projects
    if (insertError && insertError.code === '42703') {
      delete (projectData as any).branch;
      const retry = await supabaseAdmin
        .from('projects')
        .insert([projectData])
        .select()
        .single();
      project = retry.data;
      insertError = retry.error;
    }

    if (insertError) {
      console.error('Error creating project:', insertError);
      return NextResponse.json(
        { error: { message: 'Failed to create project', details: insertError } },
        { status: 500 }
      );
    }

    // New project created — bust the code map cache so next request reflects it
    invalidateProjectCodeCache();

    // Only add creator as a project member if they are a restricted user without global access
    // Admin, HR, and Management already have global access to all projects and should not clutter the project execution team
    const hasGlobalAccess = user.isAdmin || user.permissionCodes?.has(PERMISSION_NODES.PROJECTS_VIEW_ALL) || user.permissionCodes?.has('*');
    if (!hasGlobalAccess && userId !== parsed.data.assigned_employee_id) {
      const { error: memberError } = await supabaseAdmin
        .from('project_members')
        .upsert(
          {
            project_id: project.id,
            user_id: userId,
            permissions: { view: true, edit: true, upload: true, mark_done: true },
          },
          { onConflict: 'project_id,user_id' }
        );

      if (memberError) {
        console.error('Error adding creator as project member:', memberError);
      }
    }

    // Add the assigned employee / designer as a project member with full permissions
    if (parsed.data.assigned_employee_id) {
      const { error: assigneeError } = await supabaseAdmin
        .from('project_members')
        .upsert(
          {
            project_id: project.id,
            user_id: parsed.data.assigned_employee_id,
            permissions: { view: true, edit: true, upload: true, mark_done: true },
          },
          { onConflict: 'project_id,user_id' }
        );

      if (assigneeError) {
        console.error('Error adding assigned employee to project:', assigneeError);
      }
    }

    // Send in-app and WhatsApp notification to assigned employee/designer
    if (parsed.data.assigned_employee_id) {
      try {
        await NotificationService.createNotification({
          userId: parsed.data.assigned_employee_id,
          title: 'New Project Assigned',
          message: `You have been assigned to project "${parsed.data.title}" for customer ${parsed.data.customer_name}`,
          type: 'task_assigned',
          relatedId: project.id,
          relatedType: 'project',
        });
        console.log('Assignment notification sent to employee:', parsed.data.assigned_employee_id);

        try {
          const { data: employee } = await supabaseAdmin
            .from('users')
            .select('phone_number')
            .eq('id', parsed.data.assigned_employee_id)
            .single();
          if (employee?.phone_number) {
            const origin = (req as Request).headers.get('origin') || process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
            const link = `${origin}/dashboard/projects/${project.id}`;
            await sendCustomWhatsAppNotification(
              employee.phone_number,
              `🆕 New Project Assigned\n\nYou have been assigned to project "${parsed.data.title}" for customer ${parsed.data.customer_name}\n\nOpen: ${link}`
            );
          }
        } catch (_) { }
      } catch (notificationError) {
        console.error('Failed to send assignment notification:', notificationError);
      }
    }

    const projectWithCode = await attachProjectCodes(project);
    console.log('Project created successfully:', projectWithCode);
    return NextResponse.json(
      {
        success: true,
        project: projectWithCode
      },
      { status: 201 }
    );

  } catch (error) {
    console.error('Unexpected error in projects API:', error);
    return NextResponse.json(
      {
        error: {
          message: 'Internal server error',
          code: 'INTERNAL_SERVER_ERROR'
        }
      },
      { status: 500 }
    );
  }
}
