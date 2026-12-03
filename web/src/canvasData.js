function cleanString(value, fallback = "", maxLength = 500) {
  if (typeof value !== "string") return fallback;
  return value.trim().slice(0, maxLength) || fallback;
}

function stripHtml(value) {
  return cleanString(value, "", 20_000)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|div|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function canvasSubmissionStatus(submission) {
  if (!submission || typeof submission !== "object") return "unknown";
  const workflowState = cleanString(submission.workflow_state, "", 60);
  const attempt = Number(submission.attempt || 0);
  if (
    ["submitted", "graded", "pending_review"].includes(workflowState) ||
    Boolean(submission.submitted_at) ||
    attempt > 0
  ) {
    return workflowState === "graded" ? "graded" : "submitted";
  }
  return workflowState || "unsubmitted";
}

function submissionTypeLabel(types) {
  if (!Array.isArray(types) || !types.length) return "在线提交";
  const labels = {
    online_upload: "文件上传",
    online_text_entry: "文字提交",
    online_url: "链接提交",
    online_quiz: "在线测验",
    discussion_topic: "讨论回复",
    media_recording: "媒体录制",
    student_annotation: "文档批注",
    external_tool: "外部工具"
  };
  return types.map((type) => labels[type] || type).join(" · ");
}

function assignmentRequirements(description, submissionLabel) {
  const lines = description
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 12)
    .slice(0, 4);
  if (!lines.length) lines.push("打开 Canvas 作业页查看完整要求");
  lines.push(`提交方式：${submissionLabel}`);
  return lines;
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function readCanvasData(credential, { canvasList, canvasFetch, desktop, phone = false }) {
  const courses = await canvasList(
    "/api/v1/courses?enrollment_state=active&per_page=100&include[]=term",
    credential
  );
  const activeCourses = courses
    .filter((course) => course?.id && !course.access_restricted_by_date)
    .map((course) => ({
      id: String(course.id),
      name: cleanString(course.name, course.course_code || `课程 ${course.id}`, 160),
      code: cleanString(course.course_code, String(course.id), 80)
    }));

  const unavailable = { assignments: [], materials: [], modules: [] };
  const assignmentCollections = await mapWithConcurrency(activeCourses, 4, async (course) => {
    try {
      const items = await canvasList(
        `/api/v1/courses/${encodeURIComponent(
          course.id
        )}/assignments?per_page=100&order_by=due_at&include[]=submission`,
        credential
      );
      return { course, items };
    } catch (error) {
      if (error.status === 401) throw error;
      unavailable.assignments.push(course.id);
      return { course, items: [] };
    }
  });

  const assignmentCandidates = [];
  for (const { course, items } of assignmentCollections) {
    for (const assignment of items) {
      if (!assignment?.id || !assignment?.name || assignment.published === false) continue;
      assignmentCandidates.push({ course, assignment });
    }
  }

  const submissionValues = await mapWithConcurrency(
    assignmentCandidates,
    4,
    async ({ course, assignment }) => {
      if (assignment.submission) return assignment.submission;
      try {
        return await canvasFetch(
            `/api/v1/courses/${encodeURIComponent(
              course.id
            )}/assignments/${encodeURIComponent(assignment.id)}/submissions/self`,
            credential
          );
      } catch (error) {
        if (error.status === 401) throw error;
        return null;
      }
    }
  );

  const normalizedAssignments = assignmentCandidates.map(({ course, assignment }, index) => {
      const submission = submissionValues[index];
      const description = stripHtml(assignment.description);
      const submissionLabel = submissionTypeLabel(assignment.submission_types);
      const submissionState = canvasSubmissionStatus(submission);
      return {
        id: `canvas-${course.id}-${assignment.id}`,
        courseId: course.id,
        assignmentId: String(assignment.id),
        course: course.name,
        code: course.code,
        title: cleanString(assignment.name, "未命名作业", 240),
        titleEn: cleanString(assignment.name, "", 240),
        due: assignment.due_at || "",
        points:
          assignment.points_possible === null || assignment.points_possible === undefined
            ? "未设置分值"
            : `${assignment.points_possible} 分`,
        submission: submissionLabel,
        format: submissionLabel,
        priority:
          ["submitted", "graded"].includes(submissionState)
            ? "已提交"
            : assignment.due_at && new Date(assignment.due_at) - Date.now() < 48 * 60 * 60 * 1000
              ? "即将截止"
              : "待提交",
        summary:
          description.split(/\n/)[0]?.slice(0, 180) || "打开 Canvas 查看完整作业说明与附件。",
        description: description || "这门作业暂未提供文字说明，请打开 Canvas 查看详情。",
        requirements: assignmentRequirements(description, submissionLabel),
        source: (!phone && assignment.html_url) || `${credential.baseUrl}/courses/${course.id}/assignments/${assignment.id}`,
        submissionState,
        submittedAt: submission?.submitted_at || null,
        attempt: Number(submission?.attempt || 0),
        isSubmitted: ["submitted", "graded"].includes(submissionState),
        category: /class[\s_-]*attendance/i.test(assignment.name) ? "attendance" : "assignment",
        live: true
      };
  });

  const moduleCollections = await mapWithConcurrency(activeCourses, 4, async (course) => {
    try {
      const modules = await canvasList(
        `/api/v1/courses/${encodeURIComponent(
          course.id
        )}/modules?per_page=100&include[]=items`,
        credential
      );
      for (const module of modules) {
        if (!Array.isArray(module.items) || module.items_count > module.items.length) {
          try {
            module.items = await canvasList(
              `/api/v1/courses/${encodeURIComponent(course.id)}/modules/${encodeURIComponent(module.id)}/items?per_page=100`,
              credential
            );
          } catch (error) {
            if (error.status === 401) throw error;
            unavailable.modules.push({ courseId: course.id, moduleId: String(module.id) });
          }
        }
      }
      return { course, modules };
    } catch (error) {
      if (error.status === 401) throw error;
      unavailable.materials.push(course.id);
      return { course, modules: [] };
    }
  });

  const normalizedMaterials = [];
  const typeMap = {
    File: { type: "FILE", icon: "file" },
    Page: { type: "PAGE", icon: "book" },
    ExternalUrl: { type: "LINK", icon: "link" },
    ExternalTool: { type: "TOOL", icon: "link" },
    Assignment: { type: "TASK", icon: "task" },
    Quiz: { type: "QUIZ", icon: "task" },
    Discussion: { type: "DISCUSSION", icon: "book" }
  };
  const colors = ["", "teal", "gold", "blue", "ink"];
  for (const { course, modules } of moduleCollections) {
    for (const module of modules) {
      for (const item of Array.isArray(module.items) ? module.items : []) {
        if (!item?.title || item.type === "SubHeader") continue;
        const display = typeMap[item.type] || { type: item.type?.toUpperCase() || "ITEM", icon: "book" };
        normalizedMaterials.push({
          id: `canvas-material-${course.id}-${item.id}`,
          courseId: course.id,
          moduleId: String(module.id),
          ...((phone || desktop) && {locked: module.state === "locked" || !!item.locked_for_user ||
            !!item.content_details?.locked_for_user || !!item.mastery_path?.locked || module.published === false || item.published === false}),
          course: course.name,
          title: cleanString(item.title, "未命名资料", 240),
          type: display.type,
          icon: display.icon,
          color: colors[normalizedMaterials.length % colors.length],
          meta: `${module.name || "课程模块"} · Canvas`,
          updated: "来自 Canvas",
          // Resolve desktop files through their module item so Canvas also
          // checks access when html_url points at an alternate file preview.
          source:
            (!phone && (!desktop || !["File", "Page"].includes(item.type)) && item.html_url) ||
            `${credential.baseUrl}/courses/${course.id}/modules/items/${item.id}`,
          live: true
        });
      }
    }
  }

  return {
    fetchedAt: new Date().toISOString(),
    courses: activeCourses,
    assignments: normalizedAssignments,
    materials: normalizedMaterials,
    unavailable,
    counts: {
      courses: activeCourses.length,
      assignments: normalizedAssignments.length,
      materials: normalizedMaterials.length
    }
  };
}

export function reconcileCanvasSync(payload, previous) {
  const affectedCourses = new Set();
  const missingModules = new Set();
  for (const { courseId, moduleId } of payload.unavailable?.modules || []) {
    affectedCourses.add(courseId);
    missingModules.add(`${courseId}/${moduleId}`);
  }
  for (const section of ["assignments", "materials"]) {
    const missing = new Set(payload.unavailable?.[section] || []);
    if (!missing.size && (section !== "materials" || !missingModules.size)) continue;
    const currentIds = new Set(payload[section].map((item) => item.id));
    for (const courseId of missing) affectedCourses.add(courseId);
    for (const item of previous?.[section] || []) {
      if (currentIds.has(item.id)) continue;
      if (missing.has(item.courseId) ||
          (section === "materials" && missingModules.has(`${item.courseId}/${item.moduleId}`))) {
        payload[section].push(item);
      }
    }
    payload.counts[section] = payload[section].length;
  }
  if (affectedCourses.size) {
    payload.warning = `${affectedCourses.size} 门课程的部分内容暂未更新，请稍后重试。`;
  }
  return payload;
}

