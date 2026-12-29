FeatureScript 2960;
import(path : "onshape/std/geometry.fs", version : "2960.0");

// Frame: gear axis is +Z through the origin.
// Gear bottom face is on Z = 0. The hub rises above the gear top face.
// Through bore is assumed; the picture does not show the bottom.

// Half tooth angle at a radius on the involute flank, measured from the tooth center line.
function involuteHalfAngle(radius, baseRadius, pitchHalfAngle, pressureAngle)
{
    var alpha = acos(baseRadius / radius);
    // Angles carry units, so divide by radian to get the plain number the involute function needs.
    return pitchHalfAngle + (tan(pressureAngle) - pressureAngle / radian) - (tan(alpha) - alpha / radian);
}

// angle is a plain number of radians, so scale it by radian before cos and sin.
function polarPoint(radius, angle)
{
    return vector(radius * cos(angle * radian), radius * sin(angle * radian));
}

// Edges left over from sketches and unions can share a circle's position without bounding two faces.
// Fillet and chamfer fail on those, so keep only edges that bound two faces.
function twoFacedEdges(context is Context, edges is Query) returns Query
{
    var kept = qNothing();
    for (var e in evaluateQuery(context, edges))
    {
        if (size(evaluateQuery(context, qEdgeAdjacent(e, EntityType.FACE))) == 2)
        {
            kept = qUnion([kept, e]);
        }
    }
    return kept;
}

annotation { "Feature Type Name" : "Hubbed spur gear" }
export const hubbedSpurGear = defineFeature(function(context is Context, id is Id, definition is map)
    precondition
    {
        annotation { "Name" : "Tooth count" }
        isInteger(definition.toothCount, { (unitless) : [6, 18, 200] } as IntegerBoundSpec);

        annotation { "Name" : "Module" }
        isLength(definition.module, { (inch) : [0.001, 0.1, 10] } as LengthBoundSpec);

        annotation { "Name" : "Pressure angle" }
        isAngle(definition.pressureAngle, { (degree) : [10, 20, 35] } as AngleBoundSpec);

        annotation { "Name" : "Face width" }
        isLength(definition.faceWidth, { (inch) : [0.001, 0.625, 100] } as LengthBoundSpec);

        annotation { "Name" : "Hub diameter" }
        isLength(definition.hubDiameter, { (inch) : [0.001, 1.45, 100] } as LengthBoundSpec);

        annotation { "Name" : "Hub height" }
        isLength(definition.hubHeight, { (inch) : [0.001, 1.0, 100] } as LengthBoundSpec);

        annotation { "Name" : "Bore diameter" }
        isLength(definition.boreDiameter, { (inch) : [0.001, 0.6, 100] } as LengthBoundSpec);

        annotation { "Name" : "Hub top outer chamfer" }
        isLength(definition.hubTopChamfer, { (inch) : [0, 0.03, 10] } as LengthBoundSpec);

        annotation { "Name" : "Bore top chamfer" }
        isLength(definition.boreTopChamfer, { (inch) : [0, 0.03, 10] } as LengthBoundSpec);

        annotation { "Name" : "Hub base fillet" }
        isLength(definition.hubBaseFillet, { (inch) : [0, 0.03, 10] } as LengthBoundSpec);
    }
    {
        var n = definition.toothCount;
        var gearModule = definition.module;
        var pitchRadius = n * gearModule / 2;
        var outsideRadius = (n + 2) * gearModule / 2;
        var rootRadius = pitchRadius - 1.25 * gearModule;
        var baseRadius = pitchRadius * cos(definition.pressureAngle);
        var pitchHalfAngle = PI / (2 * n);
        var pitchAngle = 2 * PI / n;
        var flankSteps = 10;

        if (rootRadius <= definition.boreDiameter / 2)
        {
            throw regenError("Root diameter must be larger than the bore.");
        }
        if (definition.hubDiameter / 2 >= rootRadius)
        {
            throw regenError("Hub diameter must be smaller than the root diameter.");
        }
        if (definition.boreDiameter >= definition.hubDiameter)
        {
            throw regenError("Bore diameter must be smaller than the hub diameter.");
        }

        var sketch = newSketchOnPlane(context, id + "gearSketch", {
                "sketchPlane" : plane(vector(0, 0, 0) * inch, vector(0, 0, 1))
        });

        for (var i = 0; i < n; i += 1)
        {
            var theta = i * pitchAngle;
            var flankStartRadius = baseRadius;
            if (rootRadius > baseRadius)
            {
                flankStartRadius = rootRadius;
            }

            var baseHalf = involuteHalfAngle(flankStartRadius, baseRadius, pitchHalfAngle, definition.pressureAngle);
            if (rootRadius < baseRadius)
            {
                baseHalf = pitchHalfAngle + (tan(definition.pressureAngle) - definition.pressureAngle / radian);
            }

            var negRoot = polarPoint(rootRadius, theta - baseHalf);
            var posRoot = polarPoint(rootRadius, theta + baseHalf);

            if (rootRadius < baseRadius)
            {
                var negBase = polarPoint(baseRadius, theta - baseHalf);
                skLineSegment(sketch, "rootRise" ~ i, { "start" : negRoot, "end" : negBase });
            }

            var prev = polarPoint(flankStartRadius, theta - involuteHalfAngle(flankStartRadius, baseRadius, pitchHalfAngle, definition.pressureAngle));
            for (var s = 1; s <= flankSteps; s += 1)
            {
                var radius = flankStartRadius + (outsideRadius - flankStartRadius) * s / flankSteps;
                var half = involuteHalfAngle(radius, baseRadius, pitchHalfAngle, definition.pressureAngle);
                var pt = polarPoint(radius, theta - half);
                skLineSegment(sketch, "negFlank" ~ i ~ "_" ~ s, { "start" : prev, "end" : pt });
                prev = pt;
            }

            var negTip = polarPoint(outsideRadius, theta - involuteHalfAngle(outsideRadius, baseRadius, pitchHalfAngle, definition.pressureAngle));
            var posTip = polarPoint(outsideRadius, theta + involuteHalfAngle(outsideRadius, baseRadius, pitchHalfAngle, definition.pressureAngle));
            var tipMid = polarPoint(outsideRadius, theta);
            skArc(sketch, "tip" ~ i, { "start" : negTip, "mid" : tipMid, "end" : posTip });

            prev = posTip;
            for (var s = flankSteps - 1; s >= 0; s -= 1)
            {
                var radius = flankStartRadius + (outsideRadius - flankStartRadius) * s / flankSteps;
                var half = involuteHalfAngle(radius, baseRadius, pitchHalfAngle, definition.pressureAngle);
                var pt = polarPoint(radius, theta + half);
                skLineSegment(sketch, "posFlank" ~ i ~ "_" ~ s, { "start" : prev, "end" : pt });
                prev = pt;
            }

            if (rootRadius < baseRadius)
            {
                skLineSegment(sketch, "rootDrop" ~ i, { "start" : prev, "end" : posRoot });
            }

            var nextTheta = (i + 1) * pitchAngle;
            var nextNegRoot = polarPoint(rootRadius, nextTheta - baseHalf);
            var rootMid = polarPoint(rootRadius, theta + pitchAngle / 2);
            skArc(sketch, "root" ~ i, { "start" : posRoot, "mid" : rootMid, "end" : nextNegRoot });
        }
        skSolve(sketch);

        opExtrude(context, id + "gear", {
                "entities" : qSketchRegion(id + "gearSketch"),
                "direction" : vector(0, 0, 1),
                "endBound" : BoundingType.BLIND,
                "endDepth" : definition.faceWidth
        });

        var hubSketch = newSketchOnPlane(context, id + "hubSketch", {
                "sketchPlane" : plane(vector(0, 0, definition.faceWidth), vector(0, 0, 1))
        });
        skCircle(hubSketch, "hub", {
                "center" : vector(0, 0) * inch,
                "radius" : definition.hubDiameter / 2
        });
        skSolve(hubSketch);

        opExtrude(context, id + "hub", {
                "entities" : qSketchRegion(id + "hubSketch"),
                "direction" : vector(0, 0, 1),
                "endBound" : BoundingType.BLIND,
                "endDepth" : definition.hubHeight
        });

        opBoolean(context, id + "union", {
                "tools" : qUnion([qCreatedBy(id + "gear", EntityType.BODY), qCreatedBy(id + "hub", EntityType.BODY)]),
                "operationType" : BooleanOperationType.UNION
        });

        var boreSketch = newSketchOnPlane(context, id + "boreSketch", {
                "sketchPlane" : plane(vector(0, 0, 0) * inch, vector(0, 0, 1))
        });
        skCircle(boreSketch, "bore", {
                "center" : vector(0, 0) * inch,
                "radius" : definition.boreDiameter / 2
        });
        skSolve(boreSketch);

        opExtrude(context, id + "boreCut", {
                "entities" : qSketchRegion(id + "boreSketch"),
                "direction" : vector(0, 0, 1),
                "endBound" : BoundingType.BLIND,
                "endDepth" : definition.faceWidth + definition.hubHeight
        });
        opBoolean(context, id + "boreSubtract", {
                "tools" : qCreatedBy(id + "boreCut", EntityType.BODY),
                "targets" : qUnion([qCreatedBy(id + "gear", EntityType.BODY), qCreatedBy(id + "hub", EntityType.BODY)]),
                "operationType" : BooleanOperationType.SUBTRACTION
        });

        var topZ = definition.faceWidth + definition.hubHeight;
        var circles = qGeometry(qOwnedByBody(qEverything(EntityType.BODY), EntityType.EDGE), GeometryType.CIRCLE);

        if (definition.hubTopChamfer > 0 * inch)
        {
            var hubTopEdges = twoFacedEdges(context, qContainsPoint(circles, vector(definition.hubDiameter / 2, 0 * inch, topZ)));
            opChamfer(context, id + "hubTopChamfer", {
                    "entities" : hubTopEdges,
                    "chamferType" : ChamferType.EQUAL_OFFSETS,
                    "width" : definition.hubTopChamfer
            });
        }

        if (definition.boreTopChamfer > 0 * inch)
        {
            var boreTopEdges = twoFacedEdges(context, qContainsPoint(circles, vector(definition.boreDiameter / 2, 0 * inch, topZ)));
            opChamfer(context, id + "boreTopChamfer", {
                    "entities" : boreTopEdges,
                    "chamferType" : ChamferType.EQUAL_OFFSETS,
                    "width" : definition.boreTopChamfer
            });
        }

        if (definition.hubBaseFillet > 0 * inch)
        {
            var hubBaseEdges = twoFacedEdges(context, qContainsPoint(circles, vector(definition.hubDiameter / 2, 0 * inch, definition.faceWidth)));
            opFillet(context, id + "hubBaseFillet", {
                    "entities" : hubBaseEdges,
                    "radius" : definition.hubBaseFillet
            });
        }
    });
