const edgeCache = require("../Utils/edgeCache");
const CategorySchema = require("../models/CategorySchema");
const { FOLDERS, uploadImage, deleteFileByUrl } = require("../Utils/imageStorage")
const memoryCache = require("../Utils/memoryCache")

const CATEGORY_CACHE_KEY = "category:active"
const CATEGORY_CACHE_TTL = 60 * 1000


const CreateCategory = async (req, res) => {
    try {

        console.log("BODY:", req.body);
        console.log("FILE:", req.file);

        const {
            name,
            slug,
            parentCategory
        } = req.body;

        // Check required fields
        if (!name || !slug) {
            return res.status(400).json({
                message: "Name and slug are required"
            });
        }

        // Check image
        if (!req.file) {
            return res.status(400).json({
                message: "Category image is required"
            });
        }

        // Check existing category
        const existingCategory = await CategorySchema.findOne({ slug });

        if (existingCategory) {
            return res.status(400).json({
                message: "Category already exists"
            });
        }

        // Upload image to ImageKit
        const imageUrl = await uploadImage(req.file, FOLDERS.categories);

        // Create category
        let category;
        try {
            category = await CategorySchema.create({

                name,
                slug,

                parentCategory: parentCategory || null,

                image: imageUrl

            });
        } catch (createError) {
            await deleteFileByUrl(imageUrl);
            throw createError;
        }

        res.status(201).json({
            message: "Category created successfully",
            category
        });

    } catch (err) {

        console.log(err);

        res.status(500).json({
            message: "Server error",
            error: err.message
        });
    }
};



// GET ALL CATEGORIES
const GetCategories = async (req, res) => {
    try {

        // Requested on almost every storefront page (navbar, home, listing).
        // Cached in-process for a short time; any category write clears it
        // (see CategoryRoutes).
        const categories = await memoryCache.wrap(
            CATEGORY_CACHE_KEY,
            CATEGORY_CACHE_TTL,
            () => CategorySchema.find({
                isActive:true
            })
                .populate("parentCategory", "name slug")
                .sort({ createdAt: -1 })
                .lean()
        );

        edgeCache(res);
        res.status(200).json({
            message: "Categories fetched successfully",
            categories
        });

    } catch (err) {

        console.log(err);

        res.status(500).json({
            message: "Server error",
            error: err.message
        });
    }
};


const GetMainCategories= async(req,res)=>{
    try{
        const categories= await CategorySchema.find({
            isActive: true,
            parentCategory: null
        })
        .populate("parentCategory", "name slug")
            .sort({ createdAt: -1 });

            res.status(200).json({
                message: "Main categories fetched successfully",
                categories
            })
    }
    catch(err){
        console.log(err);
         res.status(500).json({
            message: "Server error",
            error: err.message
        });    
    }
}



// GET SINGLE CATEGORY
const GetCategory = async (req, res) => {
    try {

        const { id } = req.params;

        const category = await CategorySchema.findById(id)
            .populate("parentCategory", "name slug");

        if (!category) {
            return res.status(404).json({
                message: "Category not found"
            });
        }

        res.status(200).json({
            message: "Category fetched successfully",
            category
        });

    } catch (err) {

        console.log(err);

        res.status(500).json({
            message: "Server error",
            error: err.message
        });
    }
};


// UPDATE CATEGORY
const UpdateCategory = async (req, res) => {
    try {

        const { id } = req.params;

        const {
            name,
            slug,
            parentCategory,
            isActive
        } = req.body;

        const category = await CategorySchema.findById(id);

        if (!category) {
            return res.status(404).json({
                message: "Category not found"
            });
        }

        // Update text fields
        if (name !== undefined) category.name = name;

        if (slug !== undefined) category.slug = slug;

        if (parentCategory !== undefined) {
            category.parentCategory = parentCategory || null;
        }

        if (isActive !== undefined) {
            category.isActive = isActive;
        }


        // Update image if new file is uploaded
        const previousImage = category.image;
        let newImage = null;

        if (req.file) {
            newImage = await uploadImage(req.file, FOLDERS.categories);
            category.image = newImage;
        }


        try {
            await category.save();
        } catch (saveError) {
            if (newImage) await deleteFileByUrl(newImage);
            throw saveError;
        }

        // Remove the replaced image only after the save succeeded.
        if (newImage && previousImage && previousImage !== newImage) {
            await deleteFileByUrl(previousImage);
        }

        res.status(200).json({
            message: "Category updated successfully",
            category
        });

    } catch (err) {

        console.log(err);

        res.status(500).json({
            message: "Server error",
            error: err.message
        });
    }
};



// DELETE CATEGORY
const DeleteCategory = async (req, res) => {
    try {

        const { id } = req.params;

        const category = await CategorySchema.findById(id);

        if (!category) {
            return res.status(404).json({
                message: "Category not found"
            });
        }

        await category.deleteOne();

        // Best effort: remove the category's ImageKit file.
        await deleteFileByUrl(category.image);

        res.status(200).json({
            message: "Category deleted successfully"
        });

    } catch (err) {

        console.log(err);

        res.status(500).json({
            message: "Server error",
            error: err.message
        });
    }
};


module.exports = {CreateCategory, GetCategories, GetCategory, UpdateCategory, DeleteCategory, GetMainCategories };